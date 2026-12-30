/**
 * The mock API for Calendar, Assistant, Files, Accounts, Settings, Push and
 * Plans. The writes change an in-memory state (reset on reload), so a mock
 * session behaves like the real one: an approved card leaves, a created event
 * shows in the agenda, a disconnected account is gone.
 *
 * Scenario `featuresOff` answers every flag-gated route the way production
 * does with its default flags: the drive, Google Drive, Outlook, iCloud,
 * generic IMAP and CalDAV routes 404, /api/teams 403 TEAM_REQUIRED, and the
 * /api/orgs and /api/today/needs-you routes 404 (TEAMS_ENABLED, SHELL_V3).
 */
import { busyDaysOfYear } from "../../screens/calendar/model";
import type {
  CalendarEventWire,
  ChatMessageWire,
  EventDraftWire,
  PendingActionWire,
} from "../wire";
import { mockPendingActions } from "./fixtures";
import {
  eventsInRange,
  MOCK_BILLING,
  MOCK_CONVERSATION,
  MOCK_DRIVE_FILES,
  MOCK_DRIVE_LIMITS,
  MOCK_DRIVE_SUMMARIES,
  MOCK_GOOGLE_DRIVE_ACCOUNTS,
  MOCK_LINKED_CALENDARS,
  MOCK_NOTIFICATION_SETTINGS,
  MOCK_OLDER_CONVERSATIONS,
  MOCK_ORG_MEMBERS,
  MOCK_ORG_VIEW,
  MOCK_TEAMS,
  mockAttachmentDetail,
  mockAttachmentList,
  mockChatMessages,
  mockImapStatus,
  mockOlderMessages,
  mockReceipt,
  mockTeamAvailability,
  mockWeekEvents,
} from "./fixtures-hub";

export interface HubRequest {
  pathname: string;
  searchParams: URLSearchParams;
  method: string;
  body: unknown;
  scenario: string;
  now: number;
}

interface HubState {
  created: CalendarEventWire[];
  /** Invitation answers by event id (POST /api/calendar/:id/rsvp). */
  rsvp: Map<string, string>;
  /** Events a decline removed. */
  declined: Set<string>;
  decided: Set<string>;
  /** Every decision in order, for Playwright: [actionId, approve|reject|snooze|edited-sent]. */
  decisionLog: Array<[string, string]>;
  /** Per conversation, once it was read or written. */
  messages: Map<string, ChatMessageWire[]>;
  conversations: Array<{ id: string; title: string | null; updatedAt: string }> | null;
  /** Mail proposed by a chat turn, with what became of it. */
  chatSends: PendingActionWire[];
  /** What the next approval meets (Playwright sets it): see `approveMail`. */
  approveFault: "lost" | "gateway" | "unsure" | "held" | null;
  /** The list of approvals cannot be read (Playwright sets it). */
  approvalsDown: boolean;
  /** An account was connected in this session (the noAccounts scenario then has mail). */
  connected: boolean;
  /** Edits and deletes by event id (PATCH / DELETE /api/calendar/:id). */
  edited: Map<string, Partial<CalendarEventWire>>;
  /** How many edits were sent, for Playwright. */
  patches: number;
  deletedEvents: Set<string>;
  /** The years asked for as days. */
  yearReads: string[];
  removedInboxes: Set<string>;
  removedCalendars: Set<string>;
  removedDrive: Set<string>;
  uploaded: Array<(typeof MOCK_DRIVE_FILES)[number]>;
  notifications: typeof MOCK_NOTIFICATION_SETTINGS;
  pushTokens: Set<string>;
  /** What became of the chat's clean-up plan; a plan works once. */
  mailPlan: "USED" | "CANCELLED" | null;
  /** Mail ids a sign-in code was asked for, in order. */
  codeReads: string[];
  deleted: boolean;
}

function freshState(): HubState {
  return {
    created: [],
    rsvp: new Map(),
    declined: new Set(),
    edited: new Map(),
    patches: 0,
    deletedEvents: new Set(),
    yearReads: [],
    decided: new Set(),
    decisionLog: [],
    messages: new Map(),
    conversations: null,
    chatSends: [],
    approveFault: null,
    approvalsDown: false,
    connected: false,
    removedInboxes: new Set(),
    removedCalendars: new Set(),
    removedDrive: new Set(),
    uploaded: [],
    notifications: { ...MOCK_NOTIFICATION_SETTINGS },
    pushTokens: new Set(),
    mailPlan: null,
    codeReads: [],
    deleted: false,
  };
}

const state = freshState();
// Playwright reads the decisions the app made (mock builds only).
if (typeof window !== "undefined") {
  (window as unknown as { __klornHubMock?: unknown }).__klornHubMock = state;
}

/** The noAccounts scenario has mail once an account was connected in this session. */
export const accountConnected = () => state.connected;

function json(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const NOT_FOUND = () =>
  json(404, { message: "Route not found", error: "Not Found", statusCode: 404 });

function pendingActions(now: number, empty: boolean): PendingActionWire[] {
  return [...state.chatSends, ...mockPendingActions(now, empty)]
    .filter((a) => !state.decided.has(a.id) && a.status === "PENDING")
    .map(served);
}

/** Not a real hash, only different for different text. */
const mockVersion = (toolArgs: unknown) =>
  [...JSON.stringify(toolArgs)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16);

/** A row as the server lists it: with its version and the account it leaves from. */
function served(a: PendingActionWire): PendingActionWire {
  if (a.toolName !== "send_email") return { outcome: "PENDING", ...a };
  const reply = !!(a.toolArgs as { in_reply_to_email_id?: string }).in_reply_to_email_id;
  return {
    outcome: "PENDING",
    draftVersion: mockVersion(a.toolArgs),
    fromInbox: reply ? "inbox-work" : "primary",
    ...a,
  };
}

/** A prepared mail approved from the chat, ending the way `approveFault` says. */
function approveMail(send: PendingActionWire): Response {
  const fault = state.approveFault;
  state.approveFault = null;
  send.status = "EXECUTED";
  if (fault === "held") {
    send.outcome = "RUNNING";
    return json(200, { success: true, queued: true });
  }
  if (fault === "unsure") {
    send.status = "FAILED";
    send.outcome = "UNKNOWN";
    return json(502, {
      error: "The message may already have been sent. Check Sent Items before retrying.",
      code: "SEND_OUTCOME_UNKNOWN",
    });
  }
  send.outcome = "DONE";
  send.result = '{"success":true}';
  if (fault === "lost") throw new TypeError("Failed to fetch");
  if (fault === "gateway") return json(502, { error: "Bad gateway" });
  return json(200, { success: true, result: send.result });
}

function readBody<T>(body: unknown): T {
  if (typeof body === "string") {
    try {
      return JSON.parse(body) as T;
    } catch {
      return {} as T;
    }
  }
  return (body ?? {}) as T;
}

const MOCK_PLAN_ID = "11111111-1111-4111-8111-111111111111";
const MOCK_BATCH_ID = "22222222-2222-4222-8222-222222222222";

function mockPlanCard(now: number) {
  return {
    type: "plan",
    planId: MOCK_PLAN_ID,
    idsHash: "a".repeat(64),
    expiresAt: new Date(now + 15 * 60_000).toISOString(),
    kind: "trash",
    count: 12,
    accounts: ["minji@studio.example"],
    topSenders: [
      { address: "news@shop.example", count: 9 },
      { address: "deal@market.example", count: 3 },
    ],
    sample: [
      { id: "s1", from: "news@shop.example", subject: "이번 주말만, 전 품목 20% 할인" },
      { id: "s2", from: "deal@market.example", subject: "장바구니에 담아 둔 상품이 기다려요" },
    ],
    undoable: true,
  };
}

function mockUndoCard(now: number) {
  return {
    type: "undo",
    batchId: MOCK_BATCH_ID,
    action: "trash",
    count: 12,
    createdAt: new Date(now).toISOString(),
    undoExpiresAt: new Date(now + 30 * 24 * 60 * 60_000).toISOString(),
  };
}

/** A canned reply for a new chat turn, in the spirit of the real assistant. */
function cannedReply(
  text: string,
  now: number,
): {
  reply: string;
  eventDraft: EventDraftWire | null;
  mailActionDraft?: unknown;
  sends?: boolean;
} {
  if (/메일.*(써|보내)|write .*email/i.test(text)) {
    return {
      reply: "메일을 준비했어요. 확인하기 전에는 보내지 않아요.",
      eventDraft: null,
      sends: true,
    };
  }
  if (/되돌려|undo/i.test(text)) {
    return {
      reply: "마지막 정리를 되돌릴 수 있어요. 카드에서 확인해 주세요.",
      eventDraft: null,
      mailActionDraft: mockUndoCard(now),
    };
  }
  if (/정리|clean up/i.test(text)) {
    return {
      reply: "정리할 메일을 골랐어요. 카드에서 확인하기 전에는 아무것도 옮기지 않아요.",
      eventDraft: null,
      mailActionDraft: mockPlanCard(now),
    };
  }
  if (/회의|미팅|일정|meeting|schedule/i.test(text) && /잡|만들|schedule|set up|book/i.test(text)) {
    const start = new Date(now + 26 * 60 * 60_000);
    start.setUTCMinutes(0, 0, 0);
    return {
      reply:
        "세 캘린더 모두 비어 있는 내일 오후 시간으로 초안을 만들었어요. 카드에서 확인하고 저장해 주세요.",
      eventDraft: {
        title: "회의",
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 60 * 60_000).toISOString(),
      },
    };
  }
  return {
    reply:
      "확인했어요. 답장이 필요한 급한 메일은 박서연 님의 계약서 회신 한 통이에요. 오늘 18시가 마감이에요.",
    eventDraft: null,
  };
}

function allEvents(now: number): CalendarEventWire[] {
  return [...mockWeekEvents(now), ...state.created]
    .filter((e) => !state.declined.has(e.id) && !state.deletedEvents.has(e.id))
    .map((e) => ({ ...e, ...state.edited.get(e.id) }));
}

/**
 * What GET /api/calendar/:id/rsvp answers for a mock event: a linked calendar's
 * row is read-only, an event the user made is theirs (organizer), and only the
 * one invitation (evt-offsite) lists them as a guest.
 */
function rsvpStatus(event: CalendarEventWire) {
  if (event.sourceAccountId || event.provider !== "GOOGLE") {
    return { canRsvp: false, response: null, unavailable: "not_writable" };
  }
  if (event.id.startsWith("evt-new-")) {
    return { canRsvp: false, response: null, unavailable: "organizer" };
  }
  if (event.id !== "evt-offsite") {
    return { canRsvp: false, response: null, unavailable: "not_invited" };
  }
  return { canRsvp: true, response: state.rsvp.get(event.id) ?? "needsAction" };
}

export function handleHub(req: HubRequest): Response | null {
  const { pathname, searchParams, method, scenario, now } = req;
  const off = scenario === "featuresOff";
  const empty = scenario === "empty" || scenario === "noAccounts";

  // ── Calendar ──────────────────────────────────────────────────────────
  if (pathname === "/api/calendar" && method === "GET") {
    const all = empty ? [] : allEvents(now);
    return json(200, {
      events: eventsInRange(all, searchParams.get("start"), searchParams.get("end")),
    });
  }
  // Scenario oldServer answers this as an event id it does not know (404, below).
  if (pathname === "/api/calendar/busy-days" && scenario !== "oldServer") {
    const zone = searchParams.get("timeZone") ?? "UTC";
    const year = (searchParams.get("from") ?? "").slice(0, 4);
    state.yearReads.push(year);
    const days = [...busyDaysOfYear(empty ? [] : allEvents(now), year, zone)].sort();
    return json(200, { days: days.map((date) => ({ date, count: 1 })) });
  }
  if (pathname === "/api/calendar" && method === "POST") {
    const draft = readBody<EventDraftWire>(req.body);
    if (!draft.title?.trim() || !draft.startTime || !draft.endTime) {
      return json(400, { error: "title is required" });
    }
    const event: CalendarEventWire = {
      id: `evt-new-${state.created.length + 1}`,
      title: draft.title.trim(),
      startTime: draft.startTime,
      endTime: draft.endTime,
      location: draft.location ?? null,
      description: draft.description ?? null,
      allDay: draft.allDay === true,
      provider: "GOOGLE",
      sourceAccountId: null,
    };
    state.created.push(event);
    return json(200, event);
  }
  if (pathname === "/api/calendar/parse-event" && method === "POST") {
    const { text } = readBody<{ text?: string }>(req.body);
    const start = new Date(now + 24 * 60 * 60_000);
    start.setUTCMinutes(0, 0, 0);
    return json(200, {
      event: {
        title: (text ?? "").replace(/(내일|오늘|오후|오전|\d+시)/g, "").trim() || "새 일정",
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 60 * 60_000).toISOString(),
      },
    });
  }
  const eventId = pathname.match(/^\/api\/calendar\/([^/]+)$/)?.[1];
  if (eventId && method === "GET" && eventId !== "parse-event") {
    const found = allEvents(now).find((e) => e.id === decodeURIComponent(eventId));
    return found ? json(200, found) : json(404, { error: "Event not found" });
  }
  if (eventId && (method === "PATCH" || method === "DELETE")) {
    const found = allEvents(now).find((e) => e.id === decodeURIComponent(eventId));
    if (!found) return json(404, { error: "Event not found" });
    if (found.readOnly) return json(409, { error: "This calendar is read-only" });
    if (method === "DELETE") {
      state.deletedEvents.add(found.id);
      if (scenario === "eventLost") throw new TypeError("Failed to fetch");
      return json(204, null);
    }
    const patch = readBody<Partial<CalendarEventWire>>(req.body);
    state.patches += 1;
    // The server stores an all-day event at UTC midnight of its dates.
    for (const key of ["startTime", "endTime"] as const) {
      if (patch[key]) patch[key] = new Date(patch[key]).toISOString();
    }
    state.edited.set(found.id, { ...state.edited.get(found.id), ...patch });
    // The server did it, but its answer never arrives.
    if (scenario === "eventLost") throw new TypeError("Failed to fetch");
    const { sourceLabel: _label, ...row } = { ...found, ...patch };
    return json(200, row);
  }
  const rsvpId = pathname.match(/^\/api\/calendar\/([^/]+)\/rsvp$/)?.[1];
  if (rsvpId && (method === "GET" || method === "POST")) {
    // Dark while CALENDAR_RSVP_ENABLED is off: the default 404.
    if (off) return NOT_FOUND();
    if (scenario === "rsvpDown") return json(502, { error: "Google Calendar is unavailable" });
    const id = decodeURIComponent(rsvpId);
    const found = allEvents(now).find((e) => e.id === id);
    if (!found) return json(404, { error: "Event not found" });
    const status = rsvpStatus(found);
    if (method === "GET") return json(200, status);
    const { response } = readBody<{ response?: string }>(req.body);
    if (response !== "accepted" && response !== "tentative" && response !== "declined") {
      return json(400, { error: "response must be one of accepted, tentative, declined" });
    }
    if (!status.canRsvp) {
      return json(409, {
        error: "This event does not take an answer from Klorn.",
        code: "RSVP_UNAVAILABLE",
        unavailable: status.unavailable,
      });
    }
    state.rsvp.set(id, response);
    // As the server does with CALENDAR_HIDE_DECLINED_ENABLED on.
    const removed = response === "declined";
    if (removed) state.declined.add(id);
    return json(200, { canRsvp: true, response, removed });
  }

  // ── Teams ─────────────────────────────────────────────────────────────
  if (pathname.startsWith("/api/teams")) {
    if (off) return json(403, { error: "Team mode is not enabled.", code: "TEAM_REQUIRED" });
    if (pathname === "/api/teams") return json(200, { teams: empty ? [] : MOCK_TEAMS });
    if (/^\/api\/teams\/[^/]+\/availability$/.test(pathname))
      return json(200, mockTeamAvailability(now));
    return NOT_FOUND();
  }

  // ── Organization (Klorn Teams v1) ─────────────────────────────────────
  if (pathname.startsWith("/api/orgs")) {
    if (off) return NOT_FOUND();
    if (pathname === "/api/orgs/current" && method === "GET")
      return json(200, empty ? { org: null } : MOCK_ORG_VIEW);
    if (pathname === "/api/orgs/current/members" && method === "GET")
      return empty ? json(404, { error: "Not in an organization" }) : json(200, MOCK_ORG_MEMBERS);
    return NOT_FOUND();
  }

  // ── Today's needs-you (SHELL_V3): the one number, as the server ranks it ──
  if (pathname === "/api/today/needs-you" && method === "GET") {
    if (off) return NOT_FOUND();
    const approvals = pendingActions(now, empty);
    const items = approvals.map((a) => ({
      id: `approval:${a.id}`,
      kind: "approval" as const,
      sourceId: a.id,
      title: a.targetLabel ?? a.toolName,
      why: a.reasoning ?? "",
      inboxAccountId: null,
      inboxLabel: null,
      primaryAction: "review" as const,
      href: "/assistant/approvals",
      at: a.createdAt,
      overdue: false,
    }));
    const push = empty ? 0 : 2;
    const mail = Array.from({ length: push }, (_, i) => ({
      id: `pushMail:mock-${i}`,
      kind: "pushMail" as const,
      sourceId: `mock-${i}`,
      title: "",
      why: "",
      inboxAccountId: null,
      inboxLabel: null,
      primaryAction: "reply" as const,
      href: "/email",
      at: null,
      overdue: false,
    }));
    const all = [...mail, ...items];
    return json(200, {
      items: all,
      needsYouCount: all.length,
      incomplete: [],
      generatedAt: new Date(now).toISOString(),
    });
  }

  // ── Assistant ─────────────────────────────────────────────────────────
  if (pathname === "/api/chat/pending-actions" && method === "GET") {
    if (state.approvalsDown) return json(503, { error: "Service unavailable" });
    return json(200, { actions: pendingActions(now, empty) });
  }
  const decision = pathname.match(
    /^\/api\/chat\/pending-actions\/([^/]+)\/(approve|reject|snooze|edited-sent)$/,
  );
  if (decision?.[1] && method === "POST") {
    const id = decodeURIComponent(decision[1]);
    if (state.decided.has(id))
      return json(400, { error: "Action already executed", code: "ACTION_ALREADY_DECIDED" });
    const shown = readBody<{ draftVersion?: string }>(req.body).draftVersion;
    const stored = pendingActions(now, empty).find((a) => a.id === id);
    if (shown && stored?.draftVersion !== shown)
      return json(409, { error: "The draft changed", code: "DRAFT_CHANGED" });
    state.decided.add(id);
    state.decisionLog.push([id, decision[2] ?? ""]);
    const send = state.chatSends.find((a) => a.id === id);
    if (send) {
      if (decision[2] === "approve") return approveMail(send);
      send.status = "REJECTED";
      send.outcome = decision[2] === "edited-sent" ? "EDITED_SENT" : "REJECTED";
    }
    if (decision[2] === "approve") return json(200, { success: true, result: "ok" });
    if (decision[2] === "snooze")
      return json(200, { success: true, snoozedUntil: new Date(now + 3_600_000).toISOString() });
    return json(200, { success: true, neverSuggested: false });
  }
  const actionsOf = pathname.match(/^\/api\/chat\/conversations\/([^/]+)\/pending-actions$/);
  if (actionsOf?.[1]) {
    const id = decodeURIComponent(actionsOf[1]);
    return json(200, {
      actions: state.chatSends.filter((a) => a.conversationId === id).map(served),
    });
  }
  if (pathname === "/api/chat/conversations" && method === "GET") {
    state.conversations ??= empty ? [] : [MOCK_CONVERSATION, ...MOCK_OLDER_CONVERSATIONS];
    const q = (searchParams.get("q") ?? "").trim().toLowerCase();
    const from = Number(searchParams.get("cursor") ?? "0");
    const hits = state.conversations.filter((c) => (c.title ?? "").toLowerCase().includes(q));
    const page = hits.slice(from, from + 20).map((c) => ({ pinned: false, ...c }));
    const nextCursor = hits.length > from + 20 ? String(from + 20) : null;
    return json(200, { conversations: page, nextCursor });
  }
  if (pathname === "/api/chat/conversations" && method === "POST") {
    const conversation = {
      id: `conv-${Date.now().toString(36)}`,
      title: null,
      updatedAt: new Date(now).toISOString(),
    };
    state.conversations = [conversation, ...(state.conversations ?? [])];
    state.messages.set(conversation.id, []);
    return json(200, conversation);
  }
  if (pathname === `/api/chat/mail-plans/${MOCK_PLAN_ID}/confirm` && method === "POST") {
    if (state.mailPlan) return json(409, { success: false, code: `PLAN_${state.mailPlan}` });
    state.mailPlan = "USED";
    const result = { batchId: MOCK_BATCH_ID, status: "DONE", succeeded: 12, failed: [] };
    return json(200, { success: true, data: { kind: "trash", result } });
  }
  if (pathname === `/api/chat/mail-plans/${MOCK_PLAN_ID}/cancel` && method === "POST") {
    if (state.mailPlan) return json(409, { success: false, code: `PLAN_${state.mailPlan}` });
    state.mailPlan = "CANCELLED";
    return json(200, { success: true, data: { planId: MOCK_PLAN_ID, cancelled: true } });
  }
  if (pathname === `/api/email/actions/${MOCK_BATCH_ID}/undo` && method === "POST") {
    return json(200, { success: true, data: { restored: 12, failed: [], late: 0 } });
  }
  const thread = pathname.match(/^\/api\/chat\/conversations\/([^/]+)\/messages$/);
  if (thread?.[1]) {
    const id = decodeURIComponent(thread[1]);
    const messages =
      state.messages.get(id) ??
      (id === MOCK_CONVERSATION.id && !empty ? mockChatMessages(now) : mockOlderMessages(id));
    if (method === "GET") return json(200, { messages });
    const { text } = readBody<{ text?: string }>(req.body);
    if (!text?.trim()) return json(400, { error: "text is required" });
    const turn = cannedReply(text, now);
    const at = new Date(now).toISOString();
    const send: PendingActionWire | null = turn.sends
      ? {
          id: `pa-chat-${state.chatSends.length + 1}`,
          conversationId: id,
          conversationTitle: null,
          status: "PENDING",
          toolName: "send_email",
          toolArgs: {
            to: "jihoon@studio.example",
            subject: "내일 회의 시간",
            body: "지훈 님, 안녕하세요.\n\n내일 회의를 오후 3시로 옮겨도 될까요?",
          },
          targetLabel: null,
          reasoning: null,
          result: null,
          createdAt: at,
        }
      : null;
    if (send) state.chatSends.push(send);
    state.messages.set(id, [
      ...messages,
      {
        id: `m-${messages.length + 1}`,
        role: "USER",
        content: text.trim(),
        metadata: { source: "chat" },
        createdAt: at,
      },
      {
        id: `m-${messages.length + 2}`,
        role: "ASSISTANT",
        content: turn.reply,
        metadata: {
          source: "chat",
          ...(turn.eventDraft ? { eventDraft: turn.eventDraft } : {}),
          ...(turn.mailActionDraft ? { mailActionDraft: turn.mailActionDraft } : {}),
          ...(send ? { pendingActionIds: [send.id] } : {}),
        },
        createdAt: at,
      },
    ]);
    return json(200, turn);
  }
  if (pathname === "/api/inbox/receipt/today") return json(200, mockReceipt(now, empty));

  // ── Files ─────────────────────────────────────────────────────────────
  if (pathname.startsWith("/api/drive")) {
    if (off) return NOT_FOUND();
    if (pathname === "/api/drive/files" && method === "GET") {
      const q = (searchParams.get("q") ?? "").trim().toLowerCase();
      const provider = searchParams.get("provider");
      const files = empty
        ? []
        : [...state.uploaded, ...MOCK_DRIVE_FILES].filter(
            (f) =>
              (!provider || f.provider === provider) &&
              (!q ||
                f.name.toLowerCase().includes(q) ||
                (MOCK_DRIVE_SUMMARIES[f.id] ?? "").toLowerCase().includes(q)),
          );
      return json(200, { files, nextCursor: null });
    }
    if (pathname === "/api/drive/files" && method === "POST") {
      const form = req.body as FormData | null;
      const file = form instanceof FormData ? (form.get("file") as File | null) : null;
      if (!file)
        return json(400, { error: "invalid upload", code: "invalid-upload", retryable: false });
      const row = {
        id: `drv-up-${state.uploaded.length + 1}`,
        provider: "KLORN" as const,
        sourceKey: "klorn",
        externalId: `k-up-${state.uploaded.length + 1}`,
        name: file.name || "upload",
        mimeType: file.type || null,
        isFolder: false,
        sizeBytes: file.size,
        parentExternalId: null,
        modifiedAt: new Date(now).toISOString(),
        webUrl: null,
        readOnly: false,
      };
      state.uploaded.unshift(row);
      return json(201, { file: row });
    }
    if (pathname === "/api/drive/limits") return json(200, MOCK_DRIVE_LIMITS);
    const fileMatch = pathname.match(/^\/api\/drive\/files\/([^/]+)(\/download|\/summarize)?$/);
    if (fileMatch?.[1]) {
      const id = decodeURIComponent(fileMatch[1]);
      const file = [...state.uploaded, ...MOCK_DRIVE_FILES].find((f) => f.id === id);
      if (!file) return json(404, { error: "File not found" });
      const text = MOCK_DRIVE_SUMMARIES[id] ?? null;
      const summary = text
        ? { status: "DONE", text, error: null, summarizedAt: new Date(now).toISOString() }
        : { status: "PENDING", text: null, error: null, summarizedAt: null };
      if (fileMatch[2] === "/download") {
        return json(200, {
          url: `https://storage.mock.klorn.invalid/${file.externalId}?sig=mock`,
          expiresInSeconds: 300,
        });
      }
      if (fileMatch[2] === "/summarize") return json(200, { summary });
      return json(200, { file, summary });
    }
    if (pathname === "/api/drive/google/accounts" && method === "GET") {
      return json(200, {
        accounts: MOCK_GOOGLE_DRIVE_ACCOUNTS.filter((a) => !state.removedDrive.has(a.id)),
      });
    }
    if (pathname === "/api/drive/google/link" && method === "POST") {
      return json(200, { url: "https://accounts.google.com/o/oauth2/v2/auth?mock=drive" });
    }
    const unlink = pathname.match(/^\/api\/drive\/google\/accounts\/([^/]+)$/);
    if (unlink?.[1] && method === "DELETE") {
      state.removedDrive.add(decodeURIComponent(unlink[1]));
      return json(200, { success: true });
    }
    return NOT_FOUND();
  }
  if (pathname === "/api/email" && searchParams.get("filter") === "attachments") {
    const emails = empty ? [] : mockAttachmentList(now);
    return json(200, { emails, source: "gmail", total: emails.length, unread: 0, page: 1 });
  }
  const mailId = pathname.match(/^\/api\/email\/([^/]+)$/)?.[1];
  if (mailId && method === "GET") {
    const detail = mockAttachmentDetail(now, decodeURIComponent(mailId));
    if (detail) return json(200, detail);
  }

  // ── Accounts ──────────────────────────────────────────────────────────
  if (
    /^\/api\/auth\/(google\/(start|link-inbox|link-calendar)|outlook\/link-inbox)$/.test(pathname)
  ) {
    if (off && pathname.includes("outlook")) return NOT_FOUND();
    return json(200, {
      url: `https://accounts.example/oauth?mock=${encodeURIComponent(pathname)}`,
    });
  }
  if (pathname === "/api/auth/init-sync" && method === "POST") {
    return json(200, { synced: true, calendar: 0, contacts: 0, emails: 0 });
  }
  if (pathname === "/api/auth/link/complete" && method === "POST") {
    state.connected = true;
    return json(200, { next: "/settings?inbox=success" });
  }
  if (pathname === "/api/auth/outlook/linked-inboxes") {
    if (off) return NOT_FOUND();
    return json(200, { accounts: [] });
  }
  const imap = pathname.match(/^\/api\/(naver|icloud|generic)-imap\/(status|connect|disconnect)$/);
  if (imap?.[1]) {
    const kind = imap[1] as "naver" | "icloud" | "generic";
    if (off && kind !== "naver") return NOT_FOUND();
    if (imap[2] === "status") return json(200, mockImapStatus(kind));
    if (imap[2] === "disconnect") {
      const { email } = readBody<{ email?: string }>(req.body);
      state.removedInboxes.add(`${kind}:${email ?? ""}`);
      return json(200, { ok: true });
    }
    const body = readBody<{ email?: string; password?: string }>(req.body);
    if (!body.password || body.password.length < 6) {
      return json(400, {
        ok: false,
        message: "로그인하지 못했어요. 앱 전용 비밀번호를 확인해 주세요.",
      });
    }
    state.connected = true;
    return json(200, { ok: true, email: body.email, firstSync: true });
  }
  const linkedInbox = pathname.match(/^\/api\/auth\/(google|outlook)\/linked-inboxes\/([^/]+)$/);
  if (linkedInbox?.[2] && method === "DELETE") {
    state.removedInboxes.add(decodeURIComponent(linkedInbox[2]));
    return json(200, { success: true });
  }
  if (pathname === "/api/auth/google" && method === "DELETE") {
    state.removedInboxes.add("primary");
    return json(204, null);
  }
  const calendars = pathname.match(
    /^\/api\/(?:auth\/(google|outlook)|(caldav)-calendar)\/linked-calendars(?:\/([^/]+))?$/,
  );
  if (calendars) {
    const source = (calendars[1] ?? calendars[2]) as "google" | "outlook" | "caldav";
    if (off && source !== "google") return NOT_FOUND();
    if (calendars[3] && method === "DELETE") {
      state.removedCalendars.add(decodeURIComponent(calendars[3]));
      return json(200, { success: true });
    }
    const list = MOCK_LINKED_CALENDARS[source];
    return json(200, { accounts: list.accounts.filter((a) => !state.removedCalendars.has(a.id)) });
  }
  if (pathname === "/api/device-calendar/sources") return NOT_FOUND();
  if (pathname === "/api/providers/available") return NOT_FOUND();

  // ── Settings · Push · Plans ───────────────────────────────────────────
  if (pathname === "/api/automations" && method === "GET") return json(200, state.notifications);
  if (pathname === "/api/automations" && method === "PATCH") {
    state.notifications = {
      ...state.notifications,
      ...readBody<Partial<typeof state.notifications>>(req.body),
    };
    // The server did it, but its answer never arrives.
    if (scenario === "agentLost") throw new TypeError("Failed to fetch");
    return json(200, state.notifications);
  }
  if (pathname === "/api/auth/account" && method === "DELETE") {
    state.deleted = true;
    return json(204, null);
  }
  if (pathname === "/api/notifications/push/device-token/register" && method === "POST") {
    const { token } = readBody<{ token?: string }>(req.body);
    if (token) state.pushTokens.add(token);
    return json(201, { success: true });
  }
  if (pathname === "/api/notifications/push/device-token" && method === "DELETE")
    return json(204, null);
  const codeOf = pathname.match(/^\/api\/notifications\/desktop-verification-codes\/([^/]+)$/)?.[1];
  if (codeOf && method === "POST") {
    state.codeReads.push(codeOf);
    // The PUSH fixture mail holds a code; every other mail's is gone.
    return codeOf === "email-att-push-1"
      ? json(200, { code: "482913", expiresAt: new Date(now + 5 * 60_000).toISOString() })
      : json(404, { error: "Verification code unavailable" });
  }
  if (pathname === "/api/billing/status")
    return json(200, { ...MOCK_BILLING, mobilePurchasesOpen: !off });

  return null;
}
