/**
 * Mail routes of the mock API. Stateful for one page load (a Done row, a lane
 * move, an unsubscribe stay done while the demo runs), so screenshots and the
 * Playwright behaviour specs see the same consequences the server would give.
 *
 * Scenarios `flagsOff` and `featuresOff` answer the dark routes the way
 * production does while their flags are off (Fastify's bare 404):
 * reader-context (MAIL_V2), the by-email lane move + undo (KEYBOARD_TRIAGE),
 * subscriptions (BULK_UNSUBSCRIBE_ENABLED).
 */
import type { LiveTier, TierPinInput, TierPinWire } from "@klorn/contract";
import type { SenderBlockMode, SenderBlockScope, SenderBlockWire } from "../wire";
import { MOCK_INBOXES } from "./fixtures";
import {
  listItem,
  type MailRow,
  mailRows,
  mockMailDetail,
  mockReaderContext,
  mockReplyDraft,
  mockSenderDossier,
  mockSubscriptions,
  mockThreadBrief,
} from "./mail-fixtures";

const PAGE_SIZE = 20;
const LIVE: readonly string[] = ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"];

interface HeldMock {
  mail: MailMockState["sent"][number];
  result: unknown;
  until: number;
  status: "HELD" | "SENT" | "FAILED" | "CANCELLED";
}

export interface MailMockState {
  tiers: Map<string, LiveTier>;
  undo: Map<string, { emailId: string; previous: LiveTier | null; token: string }>;
  dismissed: Set<string>;
  snoozed: Map<string, string>;
  pins: Array<{ emailId: string; tier: string }>;
  read: Set<string>;
  starred: Set<string>;
  /** Mail that left the inbox, and how (PATCH star / POST archive / DELETE). */
  moved: Map<string, "archive" | "trash" | "spam">;
  /** Sender blocks (routes/email-sender-blocks.ts). */
  blocks: SenderBlockWire[];
  /** Lane rules (routes/email-rules.ts pins). */
  rules: TierPinWire[];
  unsubscribed: Set<string>;
  /** `from` = the linked inbox id a new mail was sent from (absent = primary). */
  sent: Array<{
    to: string;
    subject: string;
    body: string;
    from?: string;
    /** COMPOSE_V2: present only when the send had them. */
    cc?: string[];
    bcc?: string[];
    /** The mail a /send answers (reply-all goes through /send). */
    inReplyTo?: string;
    /** POST /:id/forward: the client's id for this send. */
    requestId?: string;
    /** POST /:id/forward: the mail forwarded (`body` is then the note). */
    forwardOf?: string;
    /** POST /:id/forward: the original's attachments carried (ids). */
    forwardIds?: string[];
    /** POST /compose: the files as they arrived (name, type, size). */
    files?: Array<{ name: string; type: string; size: number }>;
    /** The hash the device confirmed, as sent with the request. */
    confirmedHash?: string;
    /** POST /:id/forward: the hash of the text the device showed. */
    confirmedTextHash?: string;
  }>;
  /** Sends the server holds (`?scenario=heldSend…`); in `sent` only once they have left. */
  outbox: Map<string, HeldMock>;
  /** POST /compose-draft: every request, as sent (drafts are never sent mail). */
  aiDrafts: Array<{ intent: string; to?: string; subject?: string; body?: string }>;
}

export function createMailMockState(): MailMockState {
  return {
    tiers: new Map(),
    undo: new Map(),
    dismissed: new Set(),
    snoozed: new Map(),
    pins: [],
    read: new Set(),
    starred: new Set(),
    moved: new Map(),
    blocks: [],
    rules: [
      { id: "rule-1", scope: "domain", value: "hanbit.example", tier: "PUSH" },
      { id: "rule-2", scope: "sender", value: "billing@cloudpay.example", tier: "INFO" },
    ],
    unsubscribed: new Set(),
    sent: [],
    outbox: new Map(),
    aiDrafts: [],
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Fastify's own 404 for a dark route — no `code`, no "not found" of a record. */
function darkRoute(method: string, pathname: string): Response {
  return json(404, {
    message: `Route ${method}:${pathname} not found`,
    error: "Not Found",
    statusCode: 404,
  });
}

/**
 * POST /api/email/compose-draft (mock): a short draft that echoes the request,
 * so a test can tell a first draft from a rewrite.
 */
function mockComposeDraft(intent: string, subject: string, body: string) {
  if (body.trim()) {
    return { subject: subject || "Following up", body: `${body.trim()}\n\n(rewritten: ${intent})` };
  }
  return {
    subject: subject || "Meeting next week",
    body: `Hi,\n\n${intent}\n\nThanks,`,
  };
}

/** GET /api/email/recipients: people written to, contacts, recent senders (mock). */
const MOCK_RECIPIENTS: ReadonlyArray<{ name: string | null; address: string }> = [
  { name: "박서연", address: "seoyeon@hanbit.example" },
  { name: "김법무", address: "kim.legal@hanbit.example" },
  { name: "Mark Chen", address: "mark@partners.example" },
  { name: "이도윤", address: "doyun@studio.example" },
  { name: null, address: "finance@hanbit.example" },
];

/** The server receipt of a send (contract SendReceiptWire), for `?scenario=sendReceipts`. */
function mockReceipt(n: number, now: number) {
  return {
    id: `rcpt-mock-${n}`,
    v: "v1",
    action: "send_email",
    // Not a real hash of the bytes — the app shows the server's value as is.
    payloadHash: "5e7c0a3f9b21d4c8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9012a3b4c5d6e7",
    approvedAt: new Date(now).toISOString(),
  };
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  try {
    return JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export interface MailMockContext {
  pathname: string;
  searchParams: URLSearchParams;
  method: string;
  init: RequestInit;
  now: number;
  scenario: string;
  state: MailMockState;
}

/** Answers a mail route, or returns null so the caller tries its own routes. */
const HELD_SECONDS = 6;

/** routes/email-outbox.ts: where a held send is, and taking it back. */
function mockOutbox({ pathname, method, scenario, state }: MailMockContext): Response | null {
  const path = pathname.match(/^\/api\/email\/outbox\/([^/]+)(\/cancel)?$/);
  if (!path?.[1]) return null;
  const held = state.outbox.get(path[1]);
  if (!held) return json(404, { error: "Not found" });
  if (path[2] && method === "POST") {
    if (scenario === "heldSendTooLate" || Date.now() >= held.until || held.status !== "HELD") {
      return json(409, { error: "This mail is already being sent.", code: "SEND_NOT_HELD" });
    }
    held.status = "CANCELLED";
    return json(200, { cancelled: true });
  }
  if (held.status === "HELD" && (Date.now() >= held.until || scenario === "heldSendTooLate")) {
    const fails = scenario === "heldSendFails" || scenario === "heldSendUnknown";
    held.status = fails ? "FAILED" : "SENT";
    if (!fails) state.sent.push(held.mail);
  }
  return json(200, {
    status: held.status,
    sendAt: new Date(held.until).toISOString(),
    errorCode:
      held.status !== "FAILED"
        ? null
        : scenario === "heldSendUnknown"
          ? "OUTCOME_UNKNOWN"
          : "SEND_FAILED",
    result: held.status === "SENT" ? held.result : null,
  });
}

/** With `heldSend…`, what a send route accepted is held first, as the server does (mail/send-queue.ts). */
export function mockMailRoute(ctx: MailMockContext): Response | null {
  const { scenario, state } = ctx;
  const outbox = mockOutbox(ctx);
  if (outbox) return outbox;
  const before = state.sent.length;
  const answer = mailRoute(ctx);
  if (!scenario.startsWith("heldSend") || !answer?.ok || state.sent.length === before)
    return answer;
  const mail = state.sent.pop();
  if (!mail) return answer;
  const id = `held-${state.outbox.size + 1}`;
  const held: HeldMock = {
    mail,
    result: null,
    until: Date.now() + HELD_SECONDS * 1000,
    status: "HELD",
  };
  void answer.json().then((body) => {
    held.result = body;
  });
  state.outbox.set(id, held);
  return json(202, {
    held: true,
    outboxId: id,
    sendAt: new Date(held.until).toISOString(),
    delaySeconds: HELD_SECONDS,
  });
}

function mailRoute(ctx: MailMockContext): Response | null {
  const { pathname, searchParams, method, init, now, scenario, state } = ctx;
  const flagsOff = scenario === "flagsOff" || scenario === "featuresOff";
  const receipts = scenario === "sendReceipts" || scenario.startsWith("heldSend");
  const empty = scenario === "empty" || scenario === "noAccounts";
  const rows = empty ? [] : mailRows(now);
  const tierOf = (row: MailRow): LiveTier | null => state.tiers.get(row.id) ?? row.tier;
  const find = (id: string) => rows.find((r) => r.id === id || `g-${r.id}` === id);
  // A classified mail has one attention item; the board's fixtures name theirs
  // `att-…` (fixtures.ts), the rest get `att-<email id>`.
  const itemIdOf = (row: MailRow): string | null =>
    row.tier === null
      ? null
      : row.id.startsWith("email-att-")
        ? row.id.slice("email-".length)
        : `att-${row.id}`;
  /** Done, or a Later still ahead — what `hideHandled=1` leaves out (judge/email-lanes.ts). */
  const handled = (row: MailRow): boolean => {
    const itemId = itemIdOf(row);
    if (!itemId) return false;
    const until = state.snoozed.get(itemId);
    return state.dismissed.has(itemId) || (until !== undefined && Date.parse(until) > now);
  };

  // ── List ───────────────────────────────────────────────────────────────
  if (pathname === "/api/email" && method === "GET") {
    const tier = searchParams.get("tier");
    const inbox = searchParams.get("inbox");
    const search = searchParams.get("search")?.trim().toLowerCase() ?? "";
    const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
    const hideHandled = ["1", "true"].includes(searchParams.get("hideHandled") ?? "");
    const filtered = rows.filter((row) => {
      if (state.moved.has(row.id)) return false;
      if (hideHandled && handled(row)) return false;
      if (tier && tier !== "ALL") {
        const lane = tierOf(row) ?? "QUEUE";
        if (lane !== tier) return false;
      }
      if (inbox === "primary" && row.inbox !== null) return false;
      if (inbox && inbox !== "primary" && row.inbox !== inbox) return false;
      if (search) {
        const hay = `${row.subject} ${row.from} ${row.summary}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    return json(200, {
      emails: slice.map((row) => ({
        ...listItem(now, row),
        tier: tierOf(row),
        ...(state.read.has(row.id) ? { isRead: true } : {}),
        isStarred: state.starred.has(row.id),
      })),
      source: "gmail",
      total: filtered.length,
      unread: rows.filter((r) => r.unread).length,
      page,
      ...(scenario === "noAccounts" ? { needsConnection: true } : {}),
    });
  }

  // ── Subscriptions ──────────────────────────────────────────────────────
  if (pathname === "/api/email/subscriptions" && method === "GET") {
    if (flagsOff) return darkRoute(method, pathname);
    return json(200, {
      subscriptions: empty
        ? []
        : mockSubscriptions(now).filter(
            (s) => !state.unsubscribed.has(`${s.linkedInboxAccountId ?? ""}:${s.sender}`),
          ),
      windowDays: 90,
    });
  }
  if (pathname === "/api/email/subscriptions/unsubscribe" && method === "POST") {
    if (flagsOff) return darkRoute(method, pathname);
    const body = bodyOf(init);
    const sub = mockSubscriptions(now).find(
      (s) =>
        s.sender === body.sender && s.linkedInboxAccountId === (body.linkedInboxAccountId ?? null),
    );
    if (!sub) return json(404, { error: "Subscription not found" });
    const archived = body.archive === true ? Math.min(sub.count, 100) : 0;
    if (sub.method === "link") {
      return json(200, {
        method: "link",
        done: false,
        url: `https://${sub.sender.split("@")[1]}/unsubscribe`,
        archived,
        archiveFailed: 0,
      });
    }
    state.unsubscribed.add(`${sub.linkedInboxAccountId ?? ""}:${sub.sender}`);
    return json(200, { method: sub.method, done: true, archived, archiveFailed: 0 });
  }

  // routes/email-actions.ts: one mail to archive or trash, and its undo.
  if (pathname === "/api/email/actions" && method === "POST") {
    const { action, ids } = bodyOf(init) as { action: "archive" | "trash" | "spam"; ids: string[] };
    const id = ids[0] ?? "";
    const code =
      scenario === "mailboxRefused" ? "UNSUPPORTED" : scenario === "mailboxGone" ? "NOT_FOUND" : "";
    if (code) {
      const data = { batchId: null, status: "FAILED", succeeded: 0, failed: [{ id, code }] };
      return json(200, { success: true, data });
    }
    state.moved.set(id, action);
    const data = { batchId: `batch-${id}`, status: "DONE", succeeded: 1, failed: [] };
    return json(200, { success: true, data });
  }
  const undoneMove = pathname.match(/^\/api\/email\/actions\/batch-(.+)\/undo$/);
  if (undoneMove?.[1] && method === "POST") {
    const restored = state.moved.delete(decodeURIComponent(undoneMove[1])) ? 1 : 0;
    return json(200, { success: true, data: { restored, failed: [], late: 0 } });
  }

  // routes/email-sender-blocks.ts
  if (pathname.startsWith("/api/email/senders/blocks")) {
    if (flagsOff) return darkRoute(method, pathname);
    const refuse = (status: number, code: string) => json(status, { success: false, code });
    const ok = (data: unknown) => json(200, { success: true, data });
    const address = (row: MailRow) => (row.from.match(/<(.+)>/)?.[1] ?? row.from).toLowerCase();
    const domain = (row: MailRow) => address(row).split("@")[1] ?? "";
    const body = bodyOf(init) as Partial<Record<"emailId" | "scope" | "mode", string>> & {
      applyToExisting?: boolean;
    };
    const open = rows.filter((r) => !state.moved.has(r.id));
    const mail = open.find((r) => r.id === body.emailId);
    if (pathname === "/api/email/senders/blocks" && method === "GET") {
      return ok({ blocks: state.blocks });
    }
    if (method === "POST" && !mail) return refuse(404, "NOT_FOUND");
    if (pathname.endsWith("/preview") && mail) {
      const side = (value: string, of: (row: MailRow) => string) => ({
        value,
        count: open.filter((r) => of(r) === value).length,
        truncated: false,
      });
      const publicDomain = domain(mail) === "gmail.com";
      return ok({
        sender: side(address(mail), address),
        domain: publicDomain ? null : side(domain(mail), domain),
      });
    }
    if (method === "POST" && mail) {
      if (scenario === "blockRefused") return refuse(400, "OWN_ADDRESS");
      const of = body.scope === "DOMAIN" ? domain : address;
      const hit = body.applyToExisting ? open.filter((r) => of(r) === of(mail)) : [];
      const how = { SPAM: "spam", TRASH: "trash", ARCHIVE: "archive" } as const;
      const mode = body.mode as SenderBlockMode;
      for (const r of hit) state.moved.set(r.id, how[mode]);
      const block: SenderBlockWire = {
        id: `block-${state.blocks.length + 1}`,
        scope: body.scope as SenderBlockScope,
        value: of(mail),
        mode,
        appliedCount: hit.length,
      };
      state.blocks.push(block);
      const ruled = body.scope === "DOMAIN" ? "domain" : "sender";
      state.rules = state.rules.filter((r) => r.scope !== ruled || r.value !== block.value);
      state.rules.unshift({ id: block.id, scope: ruled, value: block.value, tier: "SILENT" });
      // The server did it, but its answer never arrives.
      if (scenario === "blockLost") throw new TypeError("Failed to fetch");
      const existing = { status: "DONE", requested: hit.length, succeeded: hit.length };
      return ok({ block, existing: body.applyToExisting ? existing : null });
    }
    const gone = state.blocks.find((b) => pathname.endsWith(`/${b.id}`));
    if (!gone) return refuse(404, "NOT_FOUND");
    state.blocks = state.blocks.filter((b) => b !== gone);
    state.rules = state.rules.filter((r) => r.id !== gone.id);
    const restoring = searchParams.get("restoreMoved") === "true" ? gone.appliedCount : 0;
    if (restoring) state.moved.clear();
    if (scenario === "blockLost") throw new TypeError("Failed to fetch");
    return ok({ id: gone.id, removed: true, restoring });
  }

  // routes/email-rules.ts
  if (pathname === "/api/email/rules/pins") {
    if (method === "GET") return json(200, { pins: empty ? [] : state.rules });
    const [pin] = (bodyOf(init).pins ?? []) as TierPinInput[];
    if (!pin) return json(400, { error: "pins must be a non-empty array." });
    if (scenario === "ruleRefused") return json(429, { error: "Too Many Requests" });
    if (pin.scope === "domain" && pin.value === "gmail.com") {
      const reason = "public mailbox domain — pin the sender instead.";
      return json(200, { applied: [], rejected: [{ pin, reason }] });
    }
    const saved = { ...pin, id: `rule-${pin.value}` };
    const others = state.rules.filter((r) => r.scope !== pin.scope || r.value !== pin.value);
    state.rules = [saved, ...others];
    // The server did it, but its answer never arrives.
    if (scenario === "ruleLost") throw new TypeError("Failed to fetch");
    return json(200, { applied: [saved], rejected: [] });
  }
  const rule = pathname.match(/^\/api\/email\/rules\/(.+)$/);
  if (rule?.[1] && method === "DELETE") {
    const id = decodeURIComponent(rule[1]);
    if (!state.rules.some((r) => r.id === id)) return json(200, { error: "Rule not found" });
    state.rules = state.rules.filter((r) => r.id !== id);
    if (scenario === "ruleLost") throw new TypeError("Failed to fetch");
    return json(200, { success: true });
  }

  if (pathname === "/api/email/sync" && method === "POST") {
    return json(200, { synced: rows.length, newCount: 0 });
  }
  if (pathname === "/api/email/compose-draft" && method === "POST") {
    // routes/email-compose-draft.ts: dark unless COMPOSE_V2_ENABLED.
    if (flagsOff) return darkRoute(method, pathname);
    const req = bodyOf(init) as { intent?: string; to?: string; subject?: string; body?: string };
    if (typeof req.intent !== "string" || !req.intent.trim()) {
      return json(400, { error: "intent is required" });
    }
    state.aiDrafts.push({ intent: req.intent, to: req.to, subject: req.subject, body: req.body });
    if (scenario === "draftUnavailable") {
      return json(503, { error: "Drafting is temporarily unavailable (timeout)." });
    }
    return json(200, mockComposeDraft(req.intent, req.subject ?? "", req.body ?? ""));
  }
  if (pathname === "/api/email/recipients" && method === "GET") {
    // routes/email-recipients.ts: dark unless COMPOSE_V2_ENABLED.
    if (flagsOff) return darkRoute(method, pathname);
    const q = (searchParams.get("q") ?? "").trim().toLowerCase();
    const limit = Number(searchParams.get("limit") ?? 6);
    const recipients = MOCK_RECIPIENTS.filter(
      (r) => !q || r.address.includes(q) || (r.name ?? "").toLowerCase().includes(q),
    ).slice(0, limit);
    return json(200, { recipients });
  }
  if (pathname === "/api/email/compose" && method === "POST") {
    // routes/email-mutations.ts POST /compose (multipart). The real server
    // re-hashes what arrived and refuses a confirmedHash that differs (409);
    // the mock records it so tests can check the device's hash themselves.
    const form = init.body instanceof FormData ? init.body : null;
    if (!form) return json(415, { error: "Expected multipart/form-data." });
    const field = (name: string) => {
      const v = form.get(name);
      return typeof v === "string" ? v : undefined;
    };
    const to = (field("to") ?? "").trim();
    const subject = (field("subject") ?? "").trim();
    const text = field("body") ?? "";
    if (!to || !subject || !text.trim()) {
      return json(400, { error: "Missing required fields: to, subject, body" });
    }
    const parseList = (raw: string | undefined) => {
      if (raw === undefined) return [];
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? v.map(String) : [];
    };
    const cc = parseList(field("cc"));
    const bcc = parseList(field("bcc"));
    const inReplyTo = field("inReplyToEmailId");
    const confirmedHash = field("confirmedHash");
    if (flagsOff && (cc.length > 0 || bcc.length > 0 || inReplyTo || confirmedHash)) {
      return json(400, { error: "This compose option is not available yet." });
    }
    const files = form
      .getAll("files")
      .filter((v): v is File => typeof v !== "string")
      .map((f) => ({ name: f.name, type: f.type, size: f.size }));
    if (files.length > 10) return json(413, { error: "You can attach at most 10 files." });
    if (files.reduce((sum, f) => sum + f.size, 0) > 20 * 1024 * 1024) {
      return json(413, { error: "Attachments exceed the 20 MB total limit." });
    }
    const account = field("linkedInboxAccountId") ?? null;
    state.sent.push({
      to,
      subject,
      body: text,
      ...(account && account !== "primary" ? { from: account } : {}),
      ...(cc.length > 0 ? { cc } : {}),
      ...(bcc.length > 0 ? { bcc } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
      files,
      ...(confirmedHash ? { confirmedHash } : {}),
    });
    return json(200, {
      success: true,
      messageId: `msg-${state.sent.length}`,
      threadId: null,
      attachedCount: files.length,
      ...(receipts
        ? {
            receipt: {
              ...mockReceipt(state.sent.length, now),
              payloadHash: confirmedHash ?? mockReceipt(state.sent.length, now).payloadHash,
            },
          }
        : {}),
    });
  }
  if (pathname === "/api/email/send" && method === "POST") {
    const body = bodyOf(init);
    if (!body.to || !body.subject || !body.body) {
      return json(400, { error: "Missing required fields: to, subject, body" });
    }
    // COMPOSE_V2: a non-empty cc / bcc is refused while the flag is off.
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    const cc = list(body.cc);
    const bcc = list(body.bcc);
    if (flagsOff && (cc.length > 0 || bcc.length > 0)) {
      return json(400, { error: "Cc and Bcc are not available yet." });
    }
    if (1 + cc.length + bcc.length > 20) {
      return json(400, { error: "Send to at most 20 recipients at once." });
    }
    // routes/email-mutations.ts resolveSendInbox: absent / null / "primary" =
    // the primary inbox; else one of the caller's linked inboxes, or 404.
    const from = body.linkedInboxAccountId;
    const account = from === undefined || from === null || from === "primary" ? null : from;
    if (account !== null && typeof account !== "string") {
      return json(400, { error: "linkedInboxAccountId must be a linked inbox id." });
    }
    const linked = account ? MOCK_INBOXES.inboxes.find((i) => i.id === account) : null;
    if (account && !linked) return json(404, { error: "Linked inbox not found" });
    if (linked && (linked.provider === "NAVER" || linked.provider === "ICLOUD")) {
      // IMAP_SEND_ENABLED off: the provider has no send surface.
      return json(501, { error: "Sending is not supported for this mailbox yet." });
    }
    state.sent.push({
      to: String(body.to),
      subject: String(body.subject),
      body: String(body.body),
      ...(account ? { from: account } : {}),
      ...(cc.length > 0 ? { cc } : {}),
      ...(bcc.length > 0 ? { bcc } : {}),
      ...(typeof body.inReplyToEmailId === "string" ? { inReplyTo: body.inReplyToEmailId } : {}),
    });
    return json(200, {
      success: true,
      messageId: `msg-${state.sent.length}`,
      threadId: null,
      ...(receipts ? { receipt: mockReceipt(state.sent.length, now) } : {}),
    });
  }

  // ── One mail ───────────────────────────────────────────────────────────
  const one = pathname.match(/^\/api\/email\/([^/]+)(?:\/(.+))?$/);
  if (one?.[1]) {
    const id = decodeURIComponent(one[1]);
    const rest = one[2] ?? "";
    const row = find(id);
    if (!row) {
      if (["lane-counts", "inboxes", "sync"].includes(id)) return null;
      // GET /:id answers a missing mail with 200 (packages/api routes/email.ts).
      const status = rest === "" && method === "GET" ? 200 : 404;
      return json(status, { error: "Email not found" });
    }
    if (rest === "" && method === "GET") {
      const detail = mockMailDetail(now, row);
      return json(200, {
        ...detail,
        // WEB_FORWARD open to this user.
        canForward: !flagsOff,
        isRead: detail.isRead || state.read.has(row.id),
        isStarred: state.starred.has(row.id),
        tier: tierOf(row),
      });
    }
    if (rest === "forward" && method === "GET") {
      if (flagsOff) return darkRoute(method, pathname);
      const text = [
        "---------- Forwarded message ----------",
        `From: ${row.from}`,
        `Date: ${new Date(mockMailDetail(now, row).date).toUTCString()}`,
        `Subject: ${row.subject}`,
        "",
        mockMailDetail(now, row).body ?? "",
      ].join("\n");
      return json(200, {
        subject: /^\s*(?:fwd?|fw|전달)\s*:/i.test(row.subject)
          ? row.subject
          : `Fwd: ${row.subject}`,
        text,
        complete: row.id !== "email-att-info-1",
        textHash: `text-${row.id}`,
      });
    }
    if (rest === "forward" && method === "POST") {
      // routes/email-forward.ts: dark unless COMPOSE_V2_ENABLED.
      if (flagsOff) return darkRoute(method, pathname);
      const body = bodyOf(init);
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
      const cc = list(body.cc);
      const bcc = list(body.bcc);
      const to = typeof body.to === "string" ? body.to.trim() : "";
      if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) {
        return json(400, { error: "to must be an address." });
      }
      if (1 + cc.length + bcc.length > 20) {
        return json(400, { error: "Send to at most 20 recipients at once." });
      }
      const note = typeof body.note === "string" ? body.note : "";
      const forwardIds = [...new Set(list(body.attachmentIds))];
      const subject = /^\s*(?:fwd?|fw|전달)\s*:/i.test(row.subject)
        ? row.subject
        : `Fwd: ${row.subject}`;
      const requestId = typeof body.requestId === "string" ? body.requestId : undefined;
      // The same request again is answered with the first one (mail/send-queue.ts).
      const again =
        requestId !== undefined &&
        state.sent.some((m) => m.requestId === requestId && m.to === to && m.body === note);
      const mailOut = {
        to,
        subject,
        body: note,
        ...(requestId ? { requestId } : {}),
        forwardOf: row.id,
        ...(cc.length > 0 ? { cc } : {}),
        ...(bcc.length > 0 ? { bcc } : {}),
        ...(forwardIds.length > 0 ? { forwardIds } : {}),
        ...(typeof body.confirmedHash === "string" ? { confirmedHash: body.confirmedHash } : {}),
        ...(typeof body.confirmedTextHash === "string"
          ? { confirmedTextHash: body.confirmedTextHash }
          : {}),
      };
      if (!again) state.sent.push(mailOut);
      // It left, but the answer never arrives.
      if (scenario === "forwardLost" && !again) throw new TypeError("Failed to fetch");
      // The real server refuses a confirmedHash that differs from its own, so
      // a forward that went out always carries the hash the device showed.
      return json(200, {
        success: true,
        messageId: `msg-${state.sent.length}`,
        threadId: null,
        subject,
        attachedCount: forwardIds.length,
        omittedAttachments: Math.max(0, (row.attachments ?? 0) - forwardIds.length),
        receipt: {
          ...mockReceipt(state.sent.length, now),
          action: "forward_external",
          payloadHash:
            // With the text confirmed the receipt covers more than the device can hash.
            typeof body.confirmedHash === "string" && typeof body.confirmedTextHash !== "string"
              ? body.confirmedHash
              : mockReceipt(state.sent.length, now).payloadHash,
        },
      });
    }
    if (rest === "read" && method === "PATCH") {
      if (bodyOf(init).isRead === false) state.read.delete(row.id);
      else state.read.add(row.id);
      return json(200, { success: true });
    }
    if (rest === "star" && method === "PATCH") {
      if (scenario === "mailboxRefused") return json(502, { error: "The mailbox refused it." });
      if (bodyOf(init).isStarred === false) state.starred.delete(row.id);
      else state.starred.add(row.id);
      return json(200, { success: true });
    }
    if (rest === "reader-context" && method === "GET") {
      if (flagsOff) return darkRoute(method, pathname);
      const tier = searchParams.get("tier");
      const view = rows.filter((r) => !tier || tier === "ALL" || (tierOf(r) ?? "QUEUE") === tier);
      const inView = view.some((r) => r.id === row.id) ? view : rows;
      return json(200, mockReaderContext(inView, row.id, tierOf));
    }
    if (rest === "thread-brief" && method === "GET") {
      return json(200, { brief: mockThreadBrief(row.id) });
    }
    if (rest === "sender-dossier" && method === "GET") {
      return json(200, mockSenderDossier(row.id));
    }
    if (/^attachments\/[^/]+\/download$/.test(rest) && method === "GET") {
      return new Response("%PDF-1.4\n% mock\n", {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      });
    }
    if (rest === "reply-draft" && method === "POST") {
      if (scenario === "draftUnavailable") {
        return json(503, { error: "Reply drafting is temporarily unavailable (timeout)." });
      }
      return json(200, mockReplyDraft(row, bodyOf(init).intent as string | undefined));
    }
    if (rest === "reply" && method === "POST") {
      const body = bodyOf(init);
      if (typeof body.body !== "string" || !body.body.trim()) {
        return json(400, { error: "Missing required field: body" });
      }
      const draft = mockReplyDraft(row, undefined);
      state.sent.push({ to: draft.to, subject: draft.subject, body: body.body });
      return json(200, {
        success: true,
        messageId: `msg-${state.sent.length}`,
        threadId: `t-${row.id}`,
        to: draft.to,
        threaded: true,
        ...(receipts ? { receipt: mockReceipt(state.sent.length, now) } : {}),
      });
    }
    if (rest === "gmail-draft" && method === "POST") {
      return json(200, { success: true, draftId: `draft-${row.id}` });
    }
    if (rest === "pin-tier") {
      const sender = /<([^>]+)>/.exec(row.from)?.[1] ?? row.from;
      if (method === "DELETE") return json(200, { pinned: false, sender });
      const tier = String(bodyOf(init).tier ?? "");
      if (!LIVE.includes(tier)) return json(400, { error: "tier must be one of the known lanes." });
      state.pins.push({ emailId: row.id, tier });
      return json(200, { pinned: true, sender, tier });
    }
  }

  // ── Triage (routes/firewall.ts) ────────────────────────────────────────
  const byEmail = pathname.match(/^\/api\/inbox\/firewall\/email\/([^/]+)$/);
  if (byEmail?.[1] && method === "POST") {
    if (flagsOff) return darkRoute(method, pathname);
    const row = find(decodeURIComponent(byEmail[1]));
    const tier = String(bodyOf(init).tier ?? "");
    if (!LIVE.includes(tier)) return json(400, { error: "tier must be a live lane" });
    if (!row || row.tier === null) {
      return json(404, {
        ok: false,
        code: "not_found",
        message: "This mail has not been classified yet.",
      });
    }
    const itemId = `att-${row.id}`;
    const token = `undo-${itemId}-${Date.now()}`;
    state.undo.set(itemId, { emailId: row.id, previous: tierOf(row), token });
    state.tiers.set(row.id, tier as LiveTier);
    return json(200, {
      ok: true,
      tier,
      itemId,
      undoToken: token,
      undoExpiresAt: new Date(now + 10 * 60_000).toISOString(),
    });
  }
  const undo = pathname.match(/^\/api\/inbox\/firewall\/([^/]+)\/undo$/);
  if (undo?.[1] && method === "POST") {
    if (flagsOff) return darkRoute(method, pathname);
    const entry = state.undo.get(decodeURIComponent(undo[1]));
    if (!entry || entry.token !== bodyOf(init).undoToken) {
      return json(409, { ok: false, code: "undo_expired", message: "Too late to undo." });
    }
    state.undo.delete(decodeURIComponent(undo[1]));
    if (entry.previous) state.tiers.set(entry.emailId, entry.previous);
    else state.tiers.delete(entry.emailId);
    return json(200, { ok: true, tier: entry.previous, alreadyUndone: false });
  }
  // Done / Later by email id (judge/attention-by-email.ts): any of the caller's
  // mail; `alreadyClear` when nothing was open to clear, and nothing is created.
  const actByEmail = pathname.match(/^\/api\/inbox\/firewall\/email\/([^/]+)\/(dismiss|snooze)$/);
  if (actByEmail?.[1] && method === "POST") {
    const row = find(decodeURIComponent(actByEmail[1]));
    if (!row) return json(404, { ok: false, code: "not_found", message: "Email not found." });
    let until: Date | null = null;
    if (actByEmail[2] === "snooze") {
      until = new Date(String(bodyOf(init).snoozeUntil ?? ""));
      if (!Number.isFinite(until.getTime()) || until.getTime() <= now) {
        return json(400, {
          ok: false,
          code: "invalid_snooze_until",
          message: "snoozeUntil must be a future ISO datetime.",
        });
      }
    }
    const itemId = itemIdOf(row);
    if (!itemId || state.dismissed.has(itemId)) {
      return json(200, { ok: true, itemId, alreadyClear: true });
    }
    if (until) {
      state.snoozed.set(itemId, until.toISOString());
      return json(200, {
        ok: true,
        itemId,
        alreadyClear: false,
        snoozedUntil: until.toISOString(),
      });
    }
    state.snoozed.delete(itemId);
    state.dismissed.add(itemId);
    return json(200, { ok: true, itemId, alreadyClear: false });
  }
  const act = pathname.match(/^\/api\/inbox\/firewall\/([^/]+)\/(dismiss|snooze)$/);
  if (act?.[1] && method === "POST") {
    if (act[2] === "snooze") {
      const until = new Date(String(bodyOf(init).snoozeUntil ?? ""));
      if (!Number.isFinite(until.getTime()) || until.getTime() <= now) {
        return json(400, { ok: false, message: "snoozeUntil must be a future ISO datetime." });
      }
      state.snoozed.set(decodeURIComponent(act[1]), until.toISOString());
      return json(200, { ok: true, snoozedUntil: until.toISOString() });
    }
    state.dismissed.add(decodeURIComponent(act[1]));
    return json(200, { ok: true });
  }
  const legacy = pathname.match(/^\/api\/inbox\/firewall\/([^/]+)$/);
  if (legacy?.[1] && legacy[1] !== "graph" && method === "POST") {
    const tier = String(bodyOf(init).tier ?? "");
    const emailId = decodeURIComponent(legacy[1]).replace(/^att-/, "email-att-");
    if (find(emailId) && LIVE.includes(tier)) state.tiers.set(emailId, tier as LiveTier);
    return json(200, { ok: true, tier });
  }
  return null;
}
