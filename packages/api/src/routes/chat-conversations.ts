/**
 * User-initiated chat conversations — the interactive assistant surface.
 *
 * Rebuilt 2026-07-06 (the original /chat surface was dropped for POC scope in
 * #424/#427). One POST = one LLM turn through the Klorn-scoped chat engine
 * (see chat-engine.ts for the tool lockdown). Free tier is admitted
 * (requireAppAccess); calendar writes stay behind POST /api/calendar's
 * own guard — chat only ever produces drafts. With
 * CHAT_MAIL_SEND_ENABLED, a turn may also prepare sends / replies: stored as
 * PENDING send_email PendingActions (ids in the reply's
 * metadata.pendingActionIds) that run only through the approve route, which
 * carries its own requireEntitled and the send receipt floor. Mail clean-ups
 * (CHAT_MAIL_ACTIONS_ENABLED) are MailActionPlan cards instead (mailActionDraft).
 *
 * Redesign Phase A (docs/design/redesign-2026-12/chat-assistant.md §12), each
 * behind its own OFF-by-default flag (agentcore/chat-flags.ts):
 * - CHAT_STEPS_ENABLED: `Accept: text/event-stream` on POST …/messages streams
 *   the turn's events (chat-turn-events.ts); GET …/turn/events replays them;
 *   POST …/turn/cancel stops the turn; the reply stores `metadata.steps`.
 * - CHAT_SOURCES_ENABLED: the reply cites mails as `[S1]` and stores
 *   `metadata.sources`.
 * - CHAT_PANEL_V2: rename / pin / delete a conversation. The list's search
 *   (`q`), paging (`cursor`) and `pinned` filter are read-only and additive,
 *   so they are not flagged.
 * Every caller that uses none of these gets exactly the responses it got before.
 */

import { randomUUID } from "node:crypto";
import type {
  ChatConversationListResponse,
  ChatDoneEventData,
  ChatFeaturesResponse,
  ChatSendMessageResponse,
  ChatTurnEvent,
} from "@klorn/contract";
import type { Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { runChatTurn } from "../agentcore/chat-engine.js";
import {
  chatDraftEditOpenTo,
  chatPanelV2OpenTo,
  chatSourcesOpenTo,
  chatStepsOpenTo,
} from "../agentcore/chat-flags.js";
import { persistSendProposals } from "../agentcore/chat-mail-send.js";
import { type ChatSendContext, PRIMARY_INBOX } from "../agentcore/chat-send-account.js";
import { autoTitle } from "../agentcore/chat-title.js";
import {
  beginTurn,
  cancelTurn,
  replayTurn,
  sseFrame,
  subscribeTurn,
  type TurnEventRecord,
  type TurnHandle,
  turnRunning,
} from "../agentcore/chat-turn-events.js";
import { isChangeCardValue } from "../agentcore/event-change-kind.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess, requireTaste } from "../billing/entitlement-guard.js";
import { tasteNotUsed } from "../billing/weekly-taste.js";
import { plansV2OpenTo } from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import type { MailActionDraft } from "../mail/chat-mail-plan.js";
import { appCardNotice } from "../mail/chat-mail-text.js";
import { cachedThreadBrief, threadBriefFacts } from "../mail/thread-brief.js";
import { resolveReaderLanguage } from "../notify/request-language.js";
import { calendarSourceScope } from "../pim/calendar-scope.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { type ShippedLanguage, toShippedLanguage } from "../shipped-languages.js";
import { wrapUntrusted } from "../untrusted.js";
import { newWork } from "../work-context.js";

const MAX_TEXT_LENGTH = 4000;
const HISTORY_LIMIT = 40;

/**
 * Fallback when the in-process turn entry is missing (e.g. a restart
 * mid-turn): an unanswered USER message this recent still counts as a turn in
 * flight. The registry itself lives in chat-turn-events.ts.
 */
const UNANSWERED_USER_MESSAGE_WINDOW_MS = 3 * 60 * 1000;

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
/** Mails one question may carry (multi-select "Ask about n selected"). */
const MAX_CONTEXT_EMAILS = 20;
const MAX_CONTEXT_ID_CHARS = 200;

/** The card type a client renders; a client that doesn't send it (the Mac app
 *  until its own card ships) gets a line in the reply saying where to confirm. */
const MAIL_ACTION_CARD = "mailAction";

/**
 * An edit / delete calendar card (S6): `eventDraft` with a `kind`. A client
 * that doesn't name it gets no such card (shipped Mac builds decode
 * `eventDraft` as a create draft and fail the whole reply on one), only the
 * reply text and a line saying where to confirm. The card stays stored on the
 * message, so the web shows it in the history.
 */
const EVENT_CHANGE_CARD = "eventChange";

const EVENT_CHANGE_NOTICE = {
  en: "I prepared this calendar change for your confirmation — open Klorn on the web to review and apply it.",
  ko: "캘린더 변경을 확인용으로 준비해 두었습니다 — 웹에서 Klorn을 열어 확인하고 적용해 주세요.",
  zh: "已准备好日历更改，等待你确认 — 请在网页版 Klorn 中查看并应用。",
} as const satisfies Record<ShippedLanguage, string>;

/** What the question is about (A7), validated. Ids are raw client values until resolved. */
interface MessageContext {
  emailId: string | null;
  emailIds: string[];
  threadId: string | null;
  eventId: string | null;
  briefing: boolean;
}

function contextId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id && id.length <= MAX_CONTEXT_ID_CHARS ? id : null;
}

/**
 * The request's `context`. Lenient like the original `emailId` (a stale or
 * odd value is ignored, never an error) except `emailIds`, whose shape and
 * size are part of the contract (400).
 */
function parseContext(
  raw: unknown,
): { ok: true; value: MessageContext } | { ok: false; error: string } {
  const empty: MessageContext = {
    emailId: null,
    emailIds: [],
    threadId: null,
    eventId: null,
    briefing: false,
  };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: true, value: empty };
  const ctx = raw as Record<string, unknown>;
  let emailIds: string[] = [];
  if (ctx.emailIds !== undefined && ctx.emailIds !== null) {
    if (!Array.isArray(ctx.emailIds) || ctx.emailIds.some((id) => typeof id !== "string")) {
      return { ok: false, error: "context.emailIds must be an array of strings" };
    }
    if (ctx.emailIds.length > MAX_CONTEXT_EMAILS) {
      return { ok: false, error: `context.emailIds may hold at most ${MAX_CONTEXT_EMAILS} ids` };
    }
    emailIds = [...new Set(ctx.emailIds.map(contextId).filter((id): id is string => id !== null))];
  }
  return {
    ok: true,
    value: {
      emailId: contextId(ctx.emailId),
      emailIds,
      threadId: contextId(ctx.threadId),
      eventId: contextId(ctx.eventId),
      briefing: ctx.briefing === true,
    },
  };
}

interface ViewContext {
  text: string;
  /** Our id of the open mail, resolved for the caller (never the raw client value). */
  emailId: string | null;
}

const inboxOf = (row: { linkedInboxAccountId: string | null }) =>
  row.linkedInboxAccountId ?? PRIMARY_INBOX;

/** The single open mail, in detail (the original `emailId` context). */
async function openMailLines(
  userId: string,
  id: string,
): Promise<{
  lines: string[];
  mail: NonNullable<ChatSendContext["openMail"]>;
  inbox: string;
} | null> {
  const email = await prisma.emailMessage.findFirst({
    where: { userId, OR: [{ id }, { gmailId: id }] },
    select: {
      id: true,
      from: true,
      subject: true,
      summary: true,
      snippet: true,
      threadId: true,
      linkedInboxAccountId: true,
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
  return {
    lines,
    mail: { id: email.id, from: email.from ?? "", subject: email.subject ?? "" },
    inbox: inboxOf(email),
  };
}

/** Several selected mails, one line each (ids to read_email them). */
async function selectedMailLines(userId: string, ids: string[]) {
  const rows = await prisma.emailMessage.findMany({
    where: { userId, OR: [{ id: { in: ids } }, { gmailId: { in: ids } }] },
    select: {
      id: true,
      from: true,
      subject: true,
      receivedAt: true,
      linkedInboxAccountId: true,
    },
    orderBy: { receivedAt: "desc" },
    take: MAX_CONTEXT_EMAILS,
  });
  if (rows.length === 0) return { lines: [], inboxes: [] };
  const lines = [
    `### Selected emails (${rows.length})`,
    ...rows.map(
      (r) =>
        `- email id: ${r.id} | ${r.receivedAt.toISOString()} | from: ${wrapUntrusted(r.from ?? "", "email-from")} | subject: ${wrapUntrusted(r.subject ?? "", "email-subject")}`,
    ),
  ];
  return { lines, inboxes: rows.map(inboxOf) };
}

/** A conversation, or the user's own mail nobody has answered yet: only received mail is stored whole. */
async function threadLines(userId: string, threadId: string) {
  const newest = await prisma.emailMessage.findFirst({
    where: { userId, threadId },
    orderBy: { receivedAt: "desc" },
    select: { id: true, subject: true, linkedInboxAccountId: true },
  });
  if (newest) {
    return {
      lines: [
        "### Open conversation",
        `- newest email id: ${newest.id} (read_thread with this id for the whole conversation)`,
        `- subject: ${wrapUntrusted(newest.subject ?? "", "email-subject")}`,
      ],
      inbox: inboxOf(newest),
    };
  }
  const sent = await prisma.sentMessage.findFirst({
    where: { userId, threadId },
    orderBy: { sentAt: "desc" },
    select: { to: true, subject: true, sentAt: true, inbox: true },
  });
  if (!sent) return null;
  return {
    lines: [
      "### Open conversation: a mail the user sent, with no reply in Klorn yet",
      `- to: ${wrapUntrusted(sent.to, "email-to")}`,
      `- subject: ${wrapUntrusted(sent.subject, "email-subject")}`,
      `- sent: ${sent.sentAt.toISOString()}`,
    ],
    inbox: sent.inbox,
  };
}

async function eventLines(userId: string, eventId: string): Promise<string[]> {
  const event = await prisma.calendarEvent.findFirst({
    // The C2 kill switch: a linked row whose sync is off is not the user's to see.
    where: { userId, id: eventId, ...calendarSourceScope() },
    select: { id: true, title: true, startTime: true, endTime: true, location: true },
  });
  if (!event) return [];
  return [
    "### Calendar event",
    `- event id: ${event.id}`,
    `- title: ${wrapUntrusted(event.title, "event-title")}`,
    `- when: ${event.startTime.toISOString()} – ${event.endTime.toISOString()}`,
    ...(event.location ? [`- location: ${wrapUntrusted(event.location, "event-location")}`] : []),
  ];
}

/**
 * Compact description of what the user is looking at, for the chat turn.
 * Ownership-scoped (a foreign id resolves to nothing, never an error — a stale
 * client must not break the conversation), and mail-derived text is wrapped as
 * untrusted so the model treats it as data, not instructions.
 */
async function buildViewContext(
  userId: string,
  ctx: MessageContext,
): Promise<{ view: ViewContext | null; send: ChatSendContext | undefined }> {
  const lines: string[] = [];
  let openMail: ChatSendContext["openMail"];
  // The open mail's account decides; without one the selection's, then the conversation's.
  const inboxes = { open: [] as string[], selected: [] as string[], thread: [] as string[] };
  // Each part degrades on its own: a lookup failure must never fail the message.
  const part = async (label: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      // A literal label (the redaction guards read it); which part failed goes in ids.
      logDbFailure("[CHAT] view-context lookup failed", err, { ids: { userId, part: label } });
    }
  };
  // One selected mail is the open mail (clean-ups may name it as "this mail").
  const openId = ctx.emailId ?? (ctx.emailIds.length === 1 ? ctx.emailIds[0] : null);
  if (openId) {
    await part("email", async () => {
      const open = await openMailLines(userId, openId);
      if (open) {
        lines.push(...open.lines);
        openMail = open.mail;
        inboxes.open.push(open.inbox);
      }
    });
  }
  const others = ctx.emailIds.filter((id) => id !== openId);
  if (others.length > 0) {
    await part("emails", async () => {
      const selected = await selectedMailLines(userId, others);
      lines.push(...selected.lines);
      inboxes.selected.push(...selected.inboxes);
    });
  }
  const threadId = ctx.threadId;
  if (threadId) {
    await part("thread", async () => {
      const thread = await threadLines(userId, threadId);
      if (!thread) return;
      lines.push(...thread.lines);
      inboxes.thread.push(thread.inbox);
    });
  }
  const eventId = ctx.eventId;
  if (eventId) {
    await part("event", async () => {
      lines.push(...(await eventLines(userId, eventId)));
    });
  }
  if (ctx.briefing) {
    lines.push(
      "### Today's briefing",
      "- The user is asking about today's briefing: call generate_briefing to read it.",
    );
  }
  const found = Object.values(inboxes).find((list) => list.length > 0);
  const askedAboutMail = !!openId || others.length > 0 || !!threadId;
  return {
    view: lines.length > 0 ? { text: lines.join("\n"), emailId: openMail?.id ?? null } : null,
    send: askedAboutMail ? { inboxes: found ? [...new Set(found)] : null, openMail } : undefined,
  };
}

function rendersCard(cards: unknown, card: string): boolean {
  return Array.isArray(cards) && cards.includes(card);
}

/**
 * The reply as answered: a client that can't render a card it was handed is
 * told where to confirm it (a mail action card, an event change card).
 */
async function replyFor(
  request: { headers: { "accept-language"?: string | string[] } },
  userId: string,
  reply: string,
  hidden: { mailDraft: MailActionDraft | undefined; eventChange: boolean },
): Promise<string> {
  const { mailDraft, eventChange } = hidden;
  if (!mailDraft && !eventChange) return reply;
  // The turn is already paid for and stored: a failed lookup reads as English.
  const language = toShippedLanguage(
    await resolveReaderLanguage({
      userId,
      acceptLanguage: request.headers["accept-language"],
    }).catch(() => "en"),
  );
  const notices = [
    ...(mailDraft ? [appCardNotice(language, mailDraft)] : []),
    ...(eventChange ? [EVENT_CHANGE_NOTICE[language]] : []),
  ];
  return [reply, ...notices].join("\n\n");
}

const CONVERSATION_LIST_LIMIT = 30;
const MESSAGE_LIST_LIMIT = 100;
const MAX_QUERY_CHARS = 200;
const MAX_TITLE_CHARS = 120;

/** A list cursor: the last row's updatedAt + id (keyset paging, newest first). */
function encodeCursor(row: { updatedAt: Date; id: string }): string {
  return Buffer.from(`${row.updatedAt.toISOString()}|${row.id}`, "utf8").toString("base64url");
}

function decodeCursor(raw: string): { updatedAt: Date; id: string } | null {
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  const sep = decoded.indexOf("|");
  if (sep <= 0) return null;
  const updatedAt = new Date(decoded.slice(0, sep));
  const id = decoded.slice(sep + 1);
  if (Number.isNaN(updatedAt.getTime()) || !id) return null;
  return { updatedAt, id };
}

function wantsEventStream(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === "string" && accept.toLowerCase().includes("text/event-stream");
}

/** Comment frames keep proxies (Render, Cloudflare) from closing an idle stream. */
const SSE_HEARTBEAT_MS = 15_000;

/**
 * Take over the response as an SSE stream. Hijacking skips the app's onSend
 * hook, so its security headers are restated here, and the headers already on
 * the reply (CORS) are carried over. Returns a writer that ignores writes once
 * the client is gone, and a close function.
 */
function openEventStream(reply: FastifyReply) {
  reply.hijack();
  const raw = reply.raw;
  const carried: Record<string, string | number | string[]> = {};
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value !== undefined) carried[name] = value as string | number | string[];
  }
  raw.writeHead(200, {
    ...carried,
    "content-type": "text/event-stream; charset=utf-8",
    // Turn events quote mail subjects and senders: never cached (CASA/ASVS V8).
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    // Nginx-style proxies otherwise buffer the stream.
    "x-accel-buffering": "no",
    connection: "keep-alive",
  });
  let open = true;
  let markClosed: () => void = () => {};
  /** Settles once the stream is over: closed here, or the client left. */
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  const heartbeat = setInterval(
    newWork(() => {
      if (open) raw.write(": ping\n\n");
    }),
    SSE_HEARTBEAT_MS,
  );
  heartbeat.unref?.();
  const stop = () => {
    open = false;
    clearInterval(heartbeat);
    markClosed();
  };
  const close = () => {
    if (!open) return;
    stop();
    raw.end();
  };
  raw.on("close", stop);
  return {
    get open() {
      return open;
    },
    closed,
    write(record: TurnEventRecord) {
      if (!open) return;
      raw.write(sseFrame(record));
      if (record.event.type === "done" || record.event.type === "error") close();
    },
    close,
  };
}

/** Free asks without counting until the new plans, then this many a week (billing/plan-policy.ts). */
const takeQuestion = requireTaste("question");
async function questionGate(request: FastifyRequest, reply: FastifyReply) {
  if (plansV2OpenTo(getUserId(request))) return takeQuestion(request, reply);
}

export async function chatConversationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireAppAccess);

  /**
   * Which chat redesign flags are open to the caller, so a client can pick
   * its surface (the web's Assistant panel, the Mac app) without a build
   * flag. Read per call, like the routes they gate; every value is false
   * while its flag is off.
   */
  app.get("/features", async (request) => {
    const userId = getUserId(request);
    const response: ChatFeaturesResponse = {
      panelV2: chatPanelV2OpenTo(userId),
      steps: chatStepsOpenTo(userId),
      sources: chatSourcesOpenTo(userId),
      draftEdit: chatDraftEditOpenTo(userId),
    };
    return response;
  });

  /**
   * The caller's chat conversations, newest first. `q` searches titles and
   * message text; `cursor` pages; `pinned=true` lists only pinned ones (the
   * panel shows them in their own section).
   */
  app.get("/conversations", async (request, reply) => {
    const userId = getUserId(request);
    const query = (request.query ?? {}) as { q?: unknown; cursor?: unknown; pinned?: unknown };
    const q = typeof query.q === "string" ? query.q.trim() : "";
    if (q.length > MAX_QUERY_CHARS) {
      return reply.code(400).send({ error: `q must be at most ${MAX_QUERY_CHARS} characters` });
    }
    let cursor: { updatedAt: Date; id: string } | null = null;
    if (typeof query.cursor === "string" && query.cursor) {
      cursor = decodeCursor(query.cursor);
      if (!cursor) return reply.code(400).send({ error: "Invalid cursor" });
    }
    const and: Prisma.ConversationWhereInput[] = [];
    if (q) {
      and.push({
        OR: [
          { title: { contains: escapeLikePattern(q), mode: "insensitive" } },
          {
            messages: {
              some: {
                role: { in: ["USER", "ASSISTANT"] },
                // Literal match: `%` and `_` in the query are characters, not wildcards.
                content: { contains: escapeLikePattern(q), mode: "insensitive" },
              },
            },
          },
        ],
      });
    }
    if (cursor) {
      and.push({
        OR: [
          { updatedAt: { lt: cursor.updatedAt } },
          { updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
        ],
      });
    }
    const rows = await prisma.conversation.findMany({
      where: {
        userId,
        source: "chat",
        ...(query.pinned === "true" ? { pinned: true } : {}),
        ...(and.length > 0 ? { AND: and } : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      // One extra row says whether another page exists.
      take: CONVERSATION_LIST_LIMIT + 1,
      select: { id: true, title: true, pinned: true, updatedAt: true },
    });
    const page = rows.slice(0, CONVERSATION_LIST_LIMIT);
    const last = page[page.length - 1];
    const response: ChatConversationListResponse = {
      conversations: page.map((c) => ({ ...c, updatedAt: c.updatedAt.toISOString() })),
      nextCursor: rows.length > CONVERSATION_LIST_LIMIT && last ? encodeCursor(last) : null,
    };
    return response;
  });

  app.post("/conversations", async (request) => {
    const userId = getUserId(request);
    const conversation = await prisma.conversation.create({
      data: { userId, source: "chat" },
      select: { id: true, title: true, updatedAt: true },
    });
    return conversation;
  });

  // Rename / pin (CHAT_PANEL_V2). A closed flag answers 404, like a route that isn't there.
  app.patch("/conversations/:id", async (request, reply) => {
    const userId = getUserId(request);
    if (!chatPanelV2OpenTo(userId)) return reply.code(404).send({ error: "Not found" });
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { title?: unknown; pinned?: unknown };
    const data: { title?: string | null; pinned?: boolean } = {};
    if (body.title !== undefined) {
      if (body.title === null) {
        data.title = null;
      } else if (typeof body.title === "string") {
        const title = body.title.replace(/\s+/g, " ").trim();
        if (!title || title.length > MAX_TITLE_CHARS) {
          return reply
            .code(400)
            .send({ error: `title must be 1-${MAX_TITLE_CHARS} characters, or null` });
        }
        data.title = title;
      } else {
        return reply.code(400).send({ error: "title must be a string or null" });
      }
    }
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== "boolean") {
        return reply.code(400).send({ error: "pinned must be a boolean" });
      }
      data.pinned = body.pinned;
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: "Nothing to update: send title and/or pinned" });
    }
    // Scoped by owner in the write itself; another user's id is the same 404.
    const updated = await prisma.conversation.updateMany({
      where: { id, userId, source: "chat" },
      data,
    });
    if (updated.count === 0) return reply.code(404).send({ error: "Conversation not found" });
    const conversation = await prisma.conversation.findFirst({
      where: { id, userId },
      select: { id: true, title: true, pinned: true, updatedAt: true },
    });
    if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
    return { ...conversation, updatedAt: conversation.updatedAt.toISOString() };
  });

  /**
   * Delete a conversation now and for good (CHAT_PANEL_V2; founder decision:
   * immediate, permanent). Messages and its pending actions go with it
   * (cascade); the Approvals mirror rows of those actions are removed in the
   * same transaction so no card points at a deleted action.
   */
  app.delete("/conversations/:id", async (request, reply) => {
    const userId = getUserId(request);
    if (!chatPanelV2OpenTo(userId)) return reply.code(404).send({ error: "Not found" });
    const { id } = request.params as { id: string };
    const conversation = await prisma.conversation.findFirst({
      where: { id, userId, source: "chat" },
      select: { id: true },
    });
    if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
    // The running turn would write its reply into a deleted conversation.
    if (turnRunning(id)) {
      return reply.code(409).send({
        error: "The previous message is still being answered.",
        code: "TURN_IN_FLIGHT",
      });
    }
    const actions = await prisma.pendingAction.findMany({
      where: { conversationId: id, userId },
      select: { id: true },
    });
    await prisma.$transaction([
      prisma.attentionItem.deleteMany({
        where: {
          userId,
          source: "PENDING_ACTION",
          sourceId: { in: actions.map((a) => a.id) },
        },
      }),
      prisma.conversation.deleteMany({ where: { id, userId } }),
    ]);
    return reply.code(204).send();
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
    {
      preHandler: questionGate,
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as {
        text?: unknown;
        context?: unknown;
        /** Card types the client renders (`mailAction`, `eventChange`). */
        cards?: unknown;
      };

      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return reply.code(400).send({ error: "text is required" });
      if (text.length > MAX_TEXT_LENGTH) {
        return reply
          .code(400)
          .send({ error: `text must be at most ${MAX_TEXT_LENGTH} characters` });
      }
      const context = parseContext(body.context);
      if (!context.ok) return reply.code(400).send({ error: context.error });

      const conversation = await prisma.conversation.findFirst({ where: { id, userId } });
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });

      // One turn per conversation at a time: a resend while the previous turn
      // still runs (client reconnected, double tap) would interleave two turns
      // over the same history. The client polls GET …/messages (or replays
      // GET …/turn/events) instead.
      const handle = beginTurn(id, userId);
      if (!handle) {
        return reply.code(409).send({
          error: "The previous message is still being answered.",
          code: "TURN_IN_FLIGHT",
        });
      }
      const stepsOpen = chatStepsOpenTo(userId);
      const rendersMailCards = rendersCard(body.cards, MAIL_ACTION_CARD);
      const rendersChangeCards = rendersCard(body.cards, EVENT_CHANGE_CARD);

      /** The turn, persisted, then answered in the JSON route's exact shape. */
      const run = async (): Promise<ChatDoneEventData> => {
        const turn = await runAndPersistTurn({
          userId,
          conversationId: id,
          conversationTitle: conversation.title,
          text,
          context: context.value,
          handle,
          steps: stepsOpen,
          sources: chatSourcesOpenTo(userId),
          changeCards: rendersChangeCards,
        });
        // A question nobody answered is not one of the week's.
        if (turn.error) await tasteNotUsed(request);
        const { mailActionDraft } = turn;
        // A client that can't render an edit / delete card gets the old shape:
        // no eventDraft, and the reply says where to confirm.
        const hideChange = !rendersChangeCards && isChangeCardValue(turn.eventDraft);
        const response: ChatSendMessageResponse = {
          reply: await replyFor(request, userId, turn.reply, {
            mailDraft: rendersMailCards ? undefined : mailActionDraft,
            eventChange: hideChange,
          }),
          eventDraft: hideChange ? null : turn.eventDraft,
          ...(mailActionDraft ? { mailActionDraft } : {}),
          pendingActionIds: turn.pendingActionIds,
          ...(turn.sources ? { sources: turn.sources } : {}),
          ...(turn.steps ? { steps: turn.steps } : {}),
          ...(turn.cancelled ? { cancelled: true } : {}),
          ...(turn.error ? { error: turn.error } : {}),
          // Set whenever `error` is (public-failure.ts). Clients branch on the
          // daily-cap codes (DAILY_COST_CAP_FREE / DAILY_COST_CAP) to show the
          // cap instead of a false "try again", and ignore the rest.
          ...(turn.errorCode ? { errorCode: turn.errorCode } : {}),
        };
        return { ...response, messageId: turn.messageId };
      };

      if (!(stepsOpen && wantsEventStream(request))) {
        try {
          const { messageId: _messageId, ...response } = await run();
          return response;
        } finally {
          handle.finish();
        }
      }

      // SSE: every event of the turn as it happens, ending with `done` (or
      // `error` when the turn could not produce a reply). The stream closing
      // early does not stop the turn: it still finishes and persists, and a
      // reconnect replays it from GET …/turn/events.
      const stream = openEventStream(reply);
      const unsubscribe = subscribeTurn(id, (record) => stream.write(record));
      try {
        handle.emit({ type: "done", data: await run() });
      } catch (err) {
        await tasteNotUsed(request);
        logDbFailure("[CHAT] streamed turn failed", err, {
          level: "error",
          ids: { conversationId: id },
        });
        captureDbFailure("[CHAT] streamed turn failed", err, {
          tags: { scope: "chat.turn.stream", userId, conversationId: id },
        });
        handle.emit({ type: "error", data: { code: "TURN_FAILED" } });
      } finally {
        unsubscribe?.();
        handle.finish();
        stream.close();
      }
      return reply;
    },
  );

  /**
   * Reconnect to a running turn (CHAT_STEPS_ENABLED): the buffered events
   * after `after` (an SSE `id`), then the rest live until `done`. 204 when
   * there is nothing to replay — no turn, or it finished and was all seen.
   */
  app.get("/conversations/:id/turn/events", async (request, reply) => {
    const userId = getUserId(request);
    if (!chatStepsOpenTo(userId)) return reply.code(404).send({ error: "Not found" });
    const { id } = request.params as { id: string };
    const { after: rawAfter } = (request.query ?? {}) as { after?: unknown };
    const lastEventId = request.headers["last-event-id"];
    const afterText =
      typeof rawAfter === "string" ? rawAfter : typeof lastEventId === "string" ? lastEventId : "0";
    const after = Number.parseInt(afterText, 10);
    if (!Number.isFinite(after) || after < 0) {
      return reply.code(400).send({ error: "after must be a non-negative integer" });
    }
    const conversation = await prisma.conversation.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!conversation) return reply.code(404).send({ error: "Conversation not found" });

    const replay = replayTurn(id, userId, after);
    if (!replay) return reply.code(204).send();

    const stream = openEventStream(reply);
    let lastSeq = after;
    const forward = (record: TurnEventRecord) => {
      if (record.seq <= lastSeq) return;
      lastSeq = record.seq;
      stream.write(record);
    };
    for (const record of replay.records) forward(record);
    if (!stream.open) return reply;
    // Subscribe, then re-read the buffer: an event emitted between the replay
    // above and the subscription is caught by the second read (seq dedupes).
    const unsubscribe = replay.running ? subscribeTurn(id, forward) : null;
    for (const record of replayTurn(id, userId, lastSeq)?.records ?? []) forward(record);
    if (!unsubscribe) {
      stream.close();
      return reply;
    }
    // The stream closes itself on done / error; wait for that (or the client leaving).
    await stream.closed;
    unsubscribe();
    return reply;
  });

  /** Stop the running turn before its next round (CHAT_STEPS_ENABLED). */
  app.post("/conversations/:id/turn/cancel", async (request, reply) => {
    const userId = getUserId(request);
    if (!chatStepsOpenTo(userId)) return reply.code(404).send({ error: "Not found" });
    const { id } = request.params as { id: string };
    const conversation = await prisma.conversation.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
    return { cancelled: cancelTurn(id, userId) };
  });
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
  context: MessageContext;
  handle: TurnHandle;
  steps: boolean;
  sources: boolean;
  /** The client renders edit / delete cards: only then does the stream announce one. */
  changeCards: boolean;
}) {
  const { userId, conversationId: id, conversationTitle, text, handle } = input;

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

  const { view, send } = await buildViewContext(userId, input.context);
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
    ...(send ? { sendContext: send } : {}),
    steps: input.steps,
    sources: input.sources,
    // Events are buffered for the SSE stream / replay only while steps are on.
    ...(input.steps ? { onEvent: (event: ChatTurnEvent) => handle.emit(event) } : {}),
    signal: handle.signal,
  });
  const mailActionDraft = result.mailActionDraft;
  // The draft's stable id, minted with the message that carries it: POST
  // /api/calendar saves a draft at most once and marks this stored card saved.
  const eventDraft = result.eventDraft ? { ...result.eventDraft, draftId: randomUUID() } : null;

  // Sends become PENDING PendingActions before the reply is stored, so the
  // reply can carry their ids. They run only via the approve route.
  const proposals = result.proposals ?? [];
  const pendingActionIds =
    proposals.length > 0
      ? await persistSendProposals({
          userId,
          conversationId: id,
          proposals,
          ...(send ? { accountKnown: true } : {}),
        })
      : [];
  const reply =
    pendingActionIds.length < proposals.length
      ? `${result.reply}${PROPOSAL_NOT_SAVED_NOTE}`
      : result.reply;

  // The turn already spent (and billed) LLM tokens — a persistence failure
  // must never eat the reply. Best-effort persist, loud signal, and the
  // client still receives the answer it paid for.
  let messageId: string | null = null;
  try {
    const stored = await prisma.message.create({
      data: {
        conversationId: id,
        role: "ASSISTANT",
        content: reply,
        metadata: {
          source: "chat",
          ...(eventDraft ? { eventDraft } : {}),
          ...(mailActionDraft ? { mailActionDraft: { ...mailActionDraft } } : {}),
          ...(pendingActionIds.length > 0 ? { pendingActionIds } : {}),
          ...(result.sources ? { sources: result.sources } : {}),
          ...(result.steps ? { steps: result.steps } : {}),
          ...(result.cancelled ? { cancelled: true } : {}),
          ...(result.error ? { turnError: result.error } : {}),
          ...(result.errorCode ? { turnErrorCode: result.errorCode } : {}),
        } as unknown as Prisma.InputJsonValue,
      },
    });
    messageId = typeof stored?.id === "string" ? stored.id : null;

    await prisma.conversation.update({
      where: { id },
      data: {
        updatedAt: new Date(),
        // The first question names the conversation until the user renames it.
        ...(conversationTitle ? {} : { title: autoTitle(text) }),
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

  // The cards the reply carries, for the stream (no-op when steps are off).
  if (input.steps) {
    if (eventDraft && (input.changeCards || !isChangeCardValue(eventDraft))) {
      handle.emit({ type: "card", data: { kind: "event", id: messageId ?? "eventDraft" } });
    }
    if (mailActionDraft) {
      const cardId = "planId" in mailActionDraft ? mailActionDraft.planId : mailActionDraft.batchId;
      handle.emit({ type: "card", data: { kind: "mailAction", id: cardId } });
    }
    for (const actionId of pendingActionIds) {
      handle.emit({ type: "card", data: { kind: "send", id: actionId } });
    }
    if (result.sources) {
      handle.emit({ type: "sources", data: { items: result.sources } });
    }
  }

  return {
    reply,
    messageId,
    eventDraft,
    mailActionDraft,
    pendingActionIds,
    sources: result.sources,
    steps: result.steps,
    cancelled: result.cancelled,
    error: result.error,
    errorCode: result.errorCode,
  };
}
