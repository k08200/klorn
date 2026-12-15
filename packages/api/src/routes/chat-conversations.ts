/**
 * User-initiated chat conversations — the interactive assistant surface.
 *
 * Rebuilt 2026-07-06 (the original /chat surface was dropped for POC scope in
 * #424/#427). One POST = one LLM turn through the Klorn-scoped chat engine
 * (see chat-engine.ts for the tool lockdown). Free tier is admitted
 * (requireAppAccess); calendar writes stay behind POST /api/calendar's
 * requireEntitled — chat only ever produces drafts. With
 * CHAT_MAIL_SEND_ENABLED, a turn may also prepare sends / replies: stored as
 * PENDING send_email PendingActions (ids in the reply's
 * metadata.pendingActionIds) that run only through the approve route, which
 * carries its own requireEntitled and the send receipt floor. Mail clean-ups
 * (CHAT_MAIL_ACTIONS_ENABLED) are MailActionPlan cards instead (mailActionDraft).
 */

import type { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { runChatTurn } from "../agentcore/chat-engine.js";
import { persistSendProposals } from "../agentcore/chat-mail-send.js";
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
const HISTORY_LIMIT = 40;

/**
 * Turns still running, by conversation id → start time. In-process is enough:
 * the API runs as a single instance. A turn is NOT tied to its HTTP request —
 * Fastify does not abort an async handler when the client disconnects, and
 * nothing here listens for the socket closing — so a turn whose client left
 * (tab closed, app backgrounded) still finishes and persists its reply; the
 * client finds it through GET …/messages (turnInFlight, then the reply).
 */
const turnsInFlight = new Map<string, number>();
/** A turn older than this is treated as gone (defense against a leaked entry). */
const TURN_IN_FLIGHT_MAX_MS = 10 * 60 * 1000;
/**
 * Fallback when the in-process entry is missing (e.g. a restart mid-turn): an
 * unanswered USER message this recent still counts as a turn in flight.
 */
const UNANSWERED_USER_MESSAGE_WINDOW_MS = 3 * 60 * 1000;

function turnRunning(conversationId: string, now = Date.now()): boolean {
  const startedAt = turnsInFlight.get(conversationId);
  if (startedAt === undefined) return false;
  if (now - startedAt > TURN_IN_FLIGHT_MAX_MS) {
    turnsInFlight.delete(conversationId);
    return false;
  }
  return true;
}

/** The SYSTEM anchor rows that only exist to own a PendingAction (chat-mail-send.ts). */
function isProposalAnchor(metadata: unknown): boolean {
  return (
    typeof metadata === "object" &&
    metadata !== null &&
    (metadata as { chatProposalAnchor?: unknown }).chatProposalAnchor === true
  );
}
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

    // The NEWEST page, returned oldest-first: a long conversation shows its
    // latest messages, not its first 100.
    const newestFirst = await prisma.message.findMany({
      where: { conversationId: id },
      orderBy: { createdAt: "desc" },
      take: MESSAGE_LIST_LIMIT,
      select: { id: true, role: true, content: true, metadata: true, createdAt: true },
    });
    const visible = newestFirst.filter((m) => !isProposalAnchor(m.metadata));
    const latest = visible[0];
    const turnInFlight =
      turnRunning(id) ||
      (latest?.role === "USER" &&
        Date.now() - new Date(latest.createdAt).getTime() < UNANSWERED_USER_MESSAGE_WINDOW_MS);
    return { messages: visible.reverse(), turnInFlight };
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

      // One turn per conversation at a time: a resend while the previous turn
      // still runs (client reconnected, double tap) would interleave two turns
      // over the same history. The client polls GET …/messages instead.
      if (turnRunning(id)) {
        return reply.code(409).send({
          error: "The previous message is still being answered.",
          code: "TURN_IN_FLIGHT",
        });
      }
      turnsInFlight.set(id, Date.now());
      let turn: Awaited<ReturnType<typeof runAndPersistTurn>>;
      try {
        turn = await runAndPersistTurn({
          userId,
          conversationId: id,
          conversationTitle: conversation.title,
          text,
          emailId: body.context?.emailId,
        });
      } finally {
        turnsInFlight.delete(id);
      }

      const { mailActionDraft } = turn;
      return {
        reply: await replyFor(
          request,
          userId,
          turn.reply,
          mailActionDraft,
          rendersMailCards(body.cards),
        ),
        eventDraft: turn.eventDraft,
        ...(mailActionDraft ? { mailActionDraft } : {}),
        pendingActionIds: turn.pendingActionIds,
        ...(turn.error ? { error: turn.error } : {}),
        // Set whenever `error` is (public-failure.ts). Clients branch on the
        // daily-cap codes (DAILY_COST_CAP_FREE / DAILY_COST_CAP) to show the
        // cap instead of a false "try again", and ignore the rest.
        ...(turn.errorCode ? { errorCode: turn.errorCode } : {}),
      };
    },
  );
}

/** Appended when a prepared send could not be saved, so the reply never points at a missing card. */
const PROPOSAL_NOT_SAVED_NOTE =
  "\n\n_(Some prepared emails could not be saved — ask me again to prepare them.)_";

/**
 * One chat turn: persist the user message, run the engine, persist the reply
 * (with any clean-up card, and any prepared sends as PENDING PendingActions).
 * Runs to the end whether or not the client is still connected.
 */
async function runAndPersistTurn(input: {
  userId: string;
  conversationId: string;
  conversationTitle: string | null;
  text: string;
  emailId: unknown;
}) {
  const { userId, conversationId: id, conversationTitle, text } = input;

  // History BEFORE persisting the new user message, so the turn's prompt
  // carries the prior thread and the new text exactly once. Proposal anchors
  // are SYSTEM rows and drop out with the role filter.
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

  const view = await buildViewContext(userId, input.emailId);
  const result = await runChatTurn({
    userId,
    history,
    userText: text,
    viewContext: view?.text ?? null,
    // A clean-up proposal may name "this mail" only as the one resolved above.
    mail: { source: "CHAT", currentEmailId: view?.emailId ?? null, conversationId: id },
    // Only this web route offers propose_send_email (still gated by
    // CHAT_MAIL_SEND_ENABLED inside the engine); Telegram never passes it.
    mailSend: true,
  });
  const mailActionDraft = result.mailActionDraft;

  // Sends become PENDING PendingActions before the reply is stored, so the
  // reply can carry their ids. They run only via the approve route.
  const proposals = result.proposals ?? [];
  const pendingActionIds =
    proposals.length > 0
      ? await persistSendProposals({ userId, conversationId: id, proposals })
      : [];
  const reply =
    pendingActionIds.length < proposals.length
      ? `${result.reply}${PROPOSAL_NOT_SAVED_NOTE}`
      : result.reply;

  // The turn already spent (and billed) LLM tokens — a persistence failure
  // must never eat the reply. Best-effort persist, loud signal, and the
  // client still receives the answer it paid for.
  try {
    await prisma.message.create({
      data: {
        conversationId: id,
        role: "ASSISTANT",
        content: reply,
        metadata: {
          source: "chat",
          ...(result.eventDraft ? { eventDraft: { ...result.eventDraft } } : {}),
          ...(mailActionDraft ? { mailActionDraft: { ...mailActionDraft } } : {}),
          ...(pendingActionIds.length > 0 ? { pendingActionIds } : {}),
          ...(result.error ? { turnError: result.error } : {}),
          ...(result.errorCode ? { turnErrorCode: result.errorCode } : {}),
        } as Prisma.InputJsonValue,
      },
    });

    await prisma.conversation.update({
      where: { id },
      data: {
        updatedAt: new Date(),
        ...(conversationTitle ? {} : { title: text.slice(0, TITLE_LENGTH) }),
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
    reply,
    eventDraft: result.eventDraft,
    mailActionDraft,
    pendingActionIds,
    error: result.error,
    errorCode: result.errorCode,
  };
}
