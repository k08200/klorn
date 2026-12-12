/**
 * User-initiated chat conversations — the interactive assistant surface.
 *
 * Rebuilt 2026-07-06 (the original /chat surface was dropped for POC scope in
 * #424/#427). One POST = one LLM turn through the Klorn-scoped chat engine
 * (see chat-engine.ts for the tool lockdown). Free tier is admitted
 * (requireAppAccess); calendar writes stay behind POST /api/calendar's
 * requireEntitled — chat only ever produces drafts.
 */

import type { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { runChatTurn } from "../agentcore/chat-engine.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { prisma } from "../db.js";
import type { MailActionDraft } from "../mail/chat-mail-plan.js";
import { appCardNotice } from "../mail/chat-mail-text.js";
import { cachedThreadBrief, threadBriefFacts } from "../mail/thread-brief.js";
import { resolveReaderLanguage } from "../notify/request-language.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { toShippedLanguage } from "../shipped-languages.js";
import { wrapUntrusted } from "../untrusted.js";

const MAX_TEXT_LENGTH = 4000;
const HISTORY_LIMIT = 20;
/** Snippet budget for the "what you're looking at" block. The assistant can
 *  pull the full body with read_email; this only has to anchor "this email". */
const VIEW_CONTEXT_SNIPPET = 400;

/** The card type a client renders; a client that doesn't send it (the Mac app
 *  until its own card ships) gets a line in the reply saying where to confirm. */
const MAIL_ACTION_CARD = "mailAction";

interface ViewContext {
  text: string;
  /** Our id of the open mail, resolved for the caller (never the raw client value). */
  emailId: string;
}

/**
 * Compact description of the mail the user currently has open, for the chat
 * turn. Ownership-scoped (a foreign id resolves to nothing, never an error —
 * a stale client must not break the conversation), and mail-derived text is
 * wrapped as untrusted so the model treats it as data, not instructions.
 */
async function buildViewContext(userId: string, rawEmailId: unknown): Promise<ViewContext | null> {
  if (typeof rawEmailId !== "string" || !rawEmailId.trim()) return null;
  const id = rawEmailId.trim();
  try {
    const email = await prisma.emailMessage.findFirst({
      where: { userId, OR: [{ id }, { gmailId: id }] },
      select: {
        id: true,
        from: true,
        subject: true,
        summary: true,
        snippet: true,
        threadId: true,
      },
    });
    if (!email) return null;
    const gist = email.summary || email.snippet || "";
    const lines = [
      `- email id: ${email.id}`,
      `- from: ${wrapUntrusted(email.from ?? "", "email-from")}`,
      `- subject: ${wrapUntrusted(email.subject ?? "", "email-subject")}`,
    ];
    if (gist) {
      lines.push(`- gist: ${wrapUntrusted(gist.slice(0, VIEW_CONTEXT_SNIPPET), "email-summary")}`);
    }
    // Cached-only: the turn already costs an LLM call, and the reading pane
    // warms this when the user opens the mail. Absent is fine — the model
    // still has read_email.
    const brief = threadBriefFacts(await cachedThreadBrief(userId, email.threadId));
    if (brief) {
      lines.push(`- thread context: ${wrapUntrusted(brief, "thread-brief")}`);
    }
    return { text: lines.join("\n"), emailId: email.id };
  } catch (err) {
    // Context is an enhancement: a lookup failure must degrade to a normal
    // turn, never fail the message the user just sent.
    logDbFailure("[CHAT] view-context lookup failed", err, { ids: { userId } });
    return null;
  }
}
function rendersMailCards(cards: unknown): boolean {
  return Array.isArray(cards) && cards.includes(MAIL_ACTION_CARD);
}

/** The reply as answered: a client that can't render the card is told where to confirm. */
async function replyFor(
  request: { headers: { "accept-language"?: string | string[] } },
  userId: string,
  reply: string,
  draft: MailActionDraft | undefined,
  rendersCards: boolean,
): Promise<string> {
  if (!draft || rendersCards) return reply;
  // The turn is already paid for and stored: a failed lookup reads as English.
  const language = toShippedLanguage(
    await resolveReaderLanguage({
      userId,
      acceptLanguage: request.headers["accept-language"],
    }).catch(() => "en"),
  );
  return `${reply}\n\n${appCardNotice(language, draft)}`;
}

const CONVERSATION_LIST_LIMIT = 30;
const MESSAGE_LIST_LIMIT = 100;
const TITLE_LENGTH = 60;

export async function chatConversationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireAppAccess);

  app.get("/conversations", async (request) => {
    const userId = getUserId(request);
    const conversations = await prisma.conversation.findMany({
      where: { userId, source: "chat" },
      orderBy: { updatedAt: "desc" },
      take: CONVERSATION_LIST_LIMIT,
      select: { id: true, title: true, updatedAt: true },
    });
    return { conversations };
  });

  app.post("/conversations", async (request) => {
    const userId = getUserId(request);
    const conversation = await prisma.conversation.create({
      data: { userId, source: "chat" },
      select: { id: true, title: true, updatedAt: true },
    });
    return conversation;
  });

  app.get("/conversations/:id/messages", async (request, reply) => {
    const userId = getUserId(request);
    const { id } = request.params as { id: string };

    const conversation = await prisma.conversation.findFirst({ where: { id, userId } });
    if (!conversation) return reply.code(404).send({ error: "Conversation not found" });

    const messages = await prisma.message.findMany({
      where: { conversationId: id },
      orderBy: { createdAt: "asc" },
      take: MESSAGE_LIST_LIMIT,
      select: { id: true, role: true, content: true, metadata: true, createdAt: true },
    });
    return { messages };
  });

  app.post(
    "/conversations/:id/messages",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as {
        text?: unknown;
        context?: { emailId?: unknown } | null;
        /** Card types the client renders (`mailAction`). */
        cards?: unknown;
      };

      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return reply.code(400).send({ error: "text is required" });
      if (text.length > MAX_TEXT_LENGTH) {
        return reply
          .code(400)
          .send({ error: `text must be at most ${MAX_TEXT_LENGTH} characters` });
      }

      const conversation = await prisma.conversation.findFirst({ where: { id, userId } });
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });

      // History BEFORE persisting the new user message, so the turn's prompt
      // carries the prior thread and the new text exactly once.
      const priorMessages = await prisma.message.findMany({
        where: { conversationId: id },
        orderBy: { createdAt: "desc" },
        take: HISTORY_LIMIT,
        select: { role: true, content: true },
      });
      const history = [...priorMessages]
        .reverse()
        .filter((m) => m.role === "USER" || m.role === "ASSISTANT")
        .map((m) => ({
          role: m.role === "USER" ? ("user" as const) : ("assistant" as const),
          content: m.content,
        }));

      await prisma.message.create({
        data: {
          conversationId: id,
          role: "USER",
          content: text,
          metadata: { source: "chat" },
        },
      });

      const view = await buildViewContext(userId, body.context?.emailId);
      const result = await runChatTurn({
        userId,
        history,
        userText: text,
        viewContext: view?.text ?? null,
        // A clean-up proposal may name "this mail" only as the one resolved above.
        mail: { source: "CHAT", currentEmailId: view?.emailId ?? null, conversationId: id },
      });
      const mailActionDraft = result.mailActionDraft;

      // The turn already spent (and billed) LLM tokens — a persistence failure
      // must never eat the reply. Best-effort persist, loud signal, and the
      // client still receives the answer it paid for.
      try {
        await prisma.message.create({
          data: {
            conversationId: id,
            role: "ASSISTANT",
            content: result.reply,
            metadata: {
              source: "chat",
              ...(result.eventDraft ? { eventDraft: { ...result.eventDraft } } : {}),
              ...(mailActionDraft ? { mailActionDraft: { ...mailActionDraft } } : {}),
              ...(result.error ? { turnError: result.error } : {}),
              ...(result.errorCode ? { turnErrorCode: result.errorCode } : {}),
            } as Prisma.InputJsonValue,
          },
        });

        await prisma.conversation.update({
          where: { id },
          data: {
            updatedAt: new Date(),
            ...(conversation.title ? {} : { title: text.slice(0, TITLE_LENGTH) }),
          },
        });
      } catch (err) {
        // The id is a path param — keep user-provided values out of the format
        // string (log-injection / tainted-format-string).
        logDbFailure("[CHAT] failed to persist chat turn", err, {
          level: "error",
          ids: { conversationId: id },
        });
        captureDbFailure("[CHAT] failed to persist chat turn", err, {
          tags: { scope: "chat.persist", userId, conversationId: id },
        });
      }

      return {
        reply: await replyFor(
          request,
          userId,
          result.reply,
          mailActionDraft,
          rendersMailCards(body.cards),
        ),
        eventDraft: result.eventDraft,
        ...(mailActionDraft ? { mailActionDraft } : {}),
        ...(result.error ? { error: result.error } : {}),
        // Set whenever `error` is (public-failure.ts). Clients branch on the
        // daily-cap codes (DAILY_COST_CAP_FREE / DAILY_COST_CAP) to show the
        // cap instead of a false "try again", and ignore the rest.
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      };
    },
  );
}
