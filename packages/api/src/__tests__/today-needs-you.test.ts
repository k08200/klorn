/**
 * GET /api/today/needs-you (shell-ia.md §4.2, §8.2): dark until SHELL_V3 on top
 * of UNIFIED_HOME, cohort-aware, one ranked list and one count from the same
 * sources Today, Approvals, the bell and the sidebar read — never QUEUE.
 */

import type {
  AccountHealthEntry,
  CustomerRepliesResponse,
  NeedsYouResponse,
} from "@klorn/contract";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
  resolveMailClient: vi.fn(),
}));
vi.mock("../agentcore/action-target.js", () => ({
  resolveActionTarget: vi.fn(async () => null),
}));

/** Requests the read finds answered (their quote went out). */
const foundAnswered: string[] = [];
const customerReplies = vi.fn<(userId: string, now: Date) => Promise<CustomerRepliesResponse>>();
vi.mock("../mail/today-customer-replies.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/today-customer-replies.js")>()),
  todayCustomerReplies: async (
    userId: string,
    now: Date,
    _cursor?: string,
    options?: { onAnswered?: (ids: readonly string[]) => void },
  ) => {
    const found = await customerReplies(userId, now);
    options?.onAnswered?.(foundAnswered);
    return found;
  },
}));

const accountHealth = vi.fn<(userId: string) => Promise<{ accounts: AccountHealthEntry[] }>>();
vi.mock("../mail/account-health.js", () => ({
  listAccountHealth: (userId: string) => accountHealth(userId),
}));

interface LaneQuery {
  userId: string;
  lane: string;
  scope: { kind: string; id?: string };
  hideHandled?: boolean;
  receivedSince?: Date;
  leaveOut?: readonly string[];
  take: number;
}
const laneIds = new Map<string, string[]>();
const laneReasons = new Map<string, string>();
const pageEmailIdsInLane = vi.fn(async (query: LaneQuery) => {
  if (query.lane === "FAIL") throw new Error("never");
  const ids = laneIds.get(query.lane) ?? [];
  const scoped = ids.filter((id) => {
    const row = emails.find((email) => email.id === id);
    if (!row) return false;
    if (query.scope.kind === "primary") return row.linkedInboxAccountId === null;
    if (query.scope.kind === "linked") return row.linkedInboxAccountId === query.scope.id;
    return true;
  });
  return { ids: scoped, total: scoped.length };
});
vi.mock("../judge/email-lanes.js", () => ({
  newestEmailIdsInLane: async (query: LaneQuery) => (await pageEmailIdsInLane(query)).ids,
  listLaneInfoByEmail: async (_userId: string, ids: string[]) =>
    new Map(
      ids
        .filter((id) => laneReasons.has(id))
        .map((id) => [id, { tier: "PUSH", reason: laneReasons.get(id) ?? null }]),
    ),
  resolveInboxScope: async (userId: string, inbox: string | undefined) => {
    if (!inbox || inbox === "all") return { kind: "all" };
    if (inbox === "primary") return { kind: "primary" };
    const own = linkedAccounts.find((account) => account.id === inbox && account.userId === userId);
    return own ? { kind: "linked", id: own.id } : { kind: "unknown" };
  },
}));

interface EmailRow {
  id: string;
  gmailId: string | null;
  userId: string;
  subject: string;
  from: string;
  isRead: boolean;
  needsReply: boolean;
  receivedAt: Date;
  threadId: string | null;
  linkedInboxAccountId: string | null;
  repliedAt?: Date | null;
}
const emails: EmailRow[] = [];
const reminders: Array<{ description: string }> = [];
interface PendingRow {
  id: string;
  userId: string;
  status: string;
  toolName: string;
  toolArgs: unknown;
  reasoning: string | null;
  createdAt: Date;
  conversation: { title: string | null } | null;
}
const pending: PendingRow[] = [];
const snoozedPending: Array<{ userId: string; sourceId: string; snoozedUntil: Date }> = [];
const linkedAccounts = [
  { id: "linked-work", userId: "user-1" },
  { id: "linked-foreign", userId: "user-2" },
];
/** The user's own account names (MAIL_V3 labels); empty = never named. */
const ownLabels: { primary: string | null; linked: Array<{ id: string; label: string | null }> } = {
  primary: null,
  linked: [],
};
let labelsFail = false;

const endedMailIds = vi.hoisted(() =>
  vi.fn(async (_userId: string, _since: Date, _now: Date) => [] as string[]),
);
vi.mock("../judge/today-ended-mail.js", () => ({ endedMailIds }));

const { sentMails } = vi.hoisted(() => ({
  sentMails: [] as Array<{
    userId: string;
    threadId: string;
    inbox: string;
    to: string;
    sentAt: Date;
    origin: string | null;
  }>,
}));

vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            userId: string;
            id?: { in: string[] };
            OR?: Array<{ id?: { in: string[] }; gmailId?: { in: string[] } }>;
          };
        }) =>
          emails.filter((row) => {
            if (row.userId !== where.userId) return false;
            if (where.id) return where.id.in.includes(row.id);
            if (where.OR) {
              return where.OR.some(
                (clause) =>
                  (clause.id && clause.id.in.includes(row.id)) ||
                  (clause.gmailId &&
                    row.gmailId !== null &&
                    clause.gmailId.in.includes(row.gmailId)),
              );
            }
            return true;
          }),
      ),
    },
    sentMessage: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        sentMails.filter((row) => row.userId === where.userId),
      ),
    },
    pendingAction: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; status: string } }) =>
        pending
          .filter((row) => row.userId === where.userId && row.status === where.status)
          .sort((a, b) => +b.createdAt - +a.createdAt),
      ),
    },
    attentionItem: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { userId: string; sourceId: { in: string[] }; snoozedUntil: { gt: Date } };
        }) =>
          snoozedPending.filter(
            (row) =>
              row.userId === where.userId &&
              where.sourceId.in.includes(row.sourceId) &&
              row.snoozedUntil > where.snoozedUntil.gt,
          ),
      ),
    },
    reminder: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; status: string } }) =>
        where.userId === "user-1" && where.status === "PENDING" ? reminders : [],
      ),
    },
    automationConfig: { findUnique: vi.fn(async () => null) },
    user: {
      findUnique: vi.fn(async (args?: { select?: Record<string, boolean> }) => {
        // Only the label read fails: the auth / entitlement guards read this row too.
        if (labelsFail && args?.select?.primaryInboxLabel) throw new Error("labels down");
        return {
          id: "user-1",
          plan: "FREE",
          role: "USER",
          primaryInboxLabel: ownLabels.primary,
        };
      }),
    },
    linkedInboxAccount: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === "user-1" ? ownLabels.linked : [],
      ),
    },
    device: {
      findUnique: vi.fn(async () => ({ id: "device-1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

const TOKEN = signToken({ userId: "user-1", email: "test@example.com" });
const auth = { authorization: `Bearer ${TOKEN}` };

async function buildApp() {
  const { todayNeedsYouRoutes } = await import("../routes/today-needs-you.js");
  const app = Fastify();
  await app.register(todayNeedsYouRoutes, { prefix: "/api/today" });
  return app;
}

async function get(url = "/api/today/needs-you?lang=en") {
  const app = await buildApp();
  try {
    return await app.inject({ method: "GET", url, headers: auth });
  } finally {
    await app.close();
  }
}

const { queueMine } = vi.hoisted(() => ({
  queueMine: vi.fn(async (_userId: string, _now: Date, _scope: unknown) => [] as unknown[]),
}));
type Answered = (mails: readonly unknown[]) => Promise<ReadonlySet<string>>;
vi.mock("../judge/queue-mine.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../judge/queue-mine.js")>()),
  queueMineMails: async (userId: string, now: Date, scope: unknown, answered: Answered) => {
    const mails = (await queueMine(userId, now, scope)) as Array<{ id: string }>;
    const done = await answered(mails);
    return mails.filter(({ id }) => !done.has(id));
  },
}));

const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000);

function email(row: Partial<EmailRow> & { id: string }): EmailRow {
  return {
    gmailId: null,
    userId: "user-1",
    subject: `Subject ${row.id}`,
    from: "Someone <someone@example.com>",
    isRead: false,
    needsReply: false,
    receivedAt: hoursAgo(1),
    threadId: `thread-${row.id}`,
    linkedInboxAccountId: null,
    ...row,
  };
}

function account(row: Partial<AccountHealthEntry>): AccountHealthEntry {
  return {
    id: null,
    email: "me@gmail.com",
    provider: "GOOGLE",
    kind: "primary",
    status: "ok",
    lastSyncedAt: null,
    errorCode: null,
    errorAt: null,
    action: null,
    ...row,
  };
}

/** The full fixture: one item of every kind, plus everything that must stay out. */
function seedEverything() {
  accountHealth.mockResolvedValue({
    accounts: [
      account({ id: null, email: "me@gmail.com", status: "ok" }),
      account({
        id: "linked-work",
        email: "me@work.com",
        kind: "linked",
        status: "reconnect",
        action: "reconnect",
      }),
      account({
        id: "linked-naver",
        email: "me@naver.com",
        kind: "linked",
        provider: "NAVER",
        status: "error",
        errorCode: "unreachable",
        errorAt: hoursAgo(2).toISOString(),
      }),
    ],
  });
  customerReplies.mockResolvedValue({
    replies: [
      {
        emailId: "quote-due",
        threadKey: JSON.stringify([null, "thread-shared"]),
        from: "Buyer <buyer@example.com>",
        subject: "Quote for 40 units",
        reason: "Asks for a quote by today",
        deadline: "Today 17:00",
        dueAt: hoursAgo(1).toISOString(),
        overdue: true,
        linkedInboxAccountId: null,
      },
    ],
    undatedQuotes: [
      {
        emailId: "quote-undated",
        threadKey: JSON.stringify(["linked-work", "thread-undated"]),
        from: "Client <client@example.com>",
        subject: "Pricing?",
        reason: "Asks for pricing",
        linkedInboxAccountId: "linked-work",
      },
    ],
    gmailCheckIncomplete: false,
    nextCursor: null,
  });
  emails.push(
    // Same thread as the overdue quote: shows once, as the quote.
    email({ id: "push-dup", threadId: "thread-shared", needsReply: true }),
    email({ id: "push-unread", receivedAt: hoursAgo(2) }),
    email({
      id: "push-reply",
      isRead: true,
      needsReply: true,
      receivedAt: hoursAgo(3),
      linkedInboxAccountId: "linked-work",
    }),
    // Read and needs no reply: handled.
    email({ id: "push-read-done", isRead: true, needsReply: false }),
    email({ id: "meet-1", receivedAt: hoursAgo(4) }),
    // The source mail of a proposal, on the linked account (by gmailId).
    email({ id: "src-mail", gmailId: "gm-src", isRead: true, linkedInboxAccountId: "linked-work" }),
  );
  laneIds.set("PUSH", ["push-dup", "push-unread", "push-reply", "push-read-done"]);
  laneIds.set("MEETING", ["meet-1"]);
  laneReasons.set("push-unread", "From your investor");
  pending.push(
    {
      id: "pa-send",
      userId: "user-1",
      status: "PENDING",
      toolName: "send_email",
      toolArgs: { to: "x@example.com", subject: "Re: Contract", in_reply_to_email_id: "gm-src" },
      reasoning: "They asked for the signed copy.",
      createdAt: hoursAgo(5),
      conversation: null,
    },
    {
      id: "pa-snoozed",
      userId: "user-1",
      status: "PENDING",
      toolName: "create_reminder",
      toolArgs: JSON.stringify({ title: "Call back" }),
      reasoning: null,
      createdAt: hoursAgo(6),
      conversation: null,
    },
    {
      id: "pa-plain",
      userId: "user-1",
      status: "PENDING",
      toolName: "create_reminder",
      toolArgs: "{not json",
      reasoning: null,
      createdAt: hoursAgo(7),
      conversation: { title: "Planning" },
    },
    {
      id: "pa-done",
      userId: "user-1",
      status: "EXECUTED",
      toolName: "send_email",
      toolArgs: {},
      reasoning: null,
      createdAt: hoursAgo(1),
      conversation: null,
    },
    {
      id: "pa-foreign",
      userId: "user-2",
      status: "PENDING",
      toolName: "send_email",
      toolArgs: {},
      reasoning: null,
      createdAt: hoursAgo(1),
      conversation: null,
    },
  );
  snoozedPending.push({
    userId: "user-1",
    sourceId: "pa-snoozed",
    snoozedUntil: new Date(NOW + 3_600_000),
  });
}

beforeEach(() => {
  vi.stubEnv("UNIFIED_HOME", "true");
  vi.stubEnv("SHELL_V3", "true");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
  emails.length = 0;
  ownLabels.primary = null;
  ownLabels.linked = [];
  labelsFail = false;
  pending.length = 0;
  snoozedPending.length = 0;
  laneIds.clear();
  laneReasons.clear();
  pageEmailIdsInLane.mockClear();
  customerReplies.mockReset();
  accountHealth.mockReset();
  customerReplies.mockResolvedValue({ replies: [], gmailCheckIncomplete: false, nextCursor: null });
  accountHealth.mockResolvedValue({ accounts: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/today/needs-you — the flag", () => {
  it("answers Fastify's own 404 while SHELL_V3 is off, before authentication", async () => {
    vi.stubEnv("SHELL_V3", "");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/today/needs-you" });
    await app.close();
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      message: "Route GET:/api/today/needs-you not found",
      error: "Not Found",
      statusCode: 404,
    });
    expect(customerReplies).not.toHaveBeenCalled();
  });

  it("stays dark while UNIFIED_HOME is off, even with SHELL_V3 on", async () => {
    vi.stubEnv("UNIFIED_HOME", "");
    expect((await get()).statusCode).toBe(404);
  });

  it("requires a session once the flag is on", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/today/needs-you" });
    await app.close();
    expect(res.statusCode).toBe(401);
  });

  it("in cohort mode answers 404 outside the cohort and 200 inside it", async () => {
    vi.stubEnv("SHELL_V3", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    expect((await get()).statusCode).toBe(404);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else, user-1");
    expect((await get()).statusCode).toBe(200);
  });

  it("config: shellV3OpenTo is false without UNIFIED_HOME and follows the cohort", async () => {
    const { shellV3OpenTo, shellV3Live } = await import("../config.js");
    expect(shellV3OpenTo("user-1")).toBe(true);
    vi.stubEnv("UNIFIED_HOME", "false");
    expect(shellV3OpenTo("user-1")).toBe(false);
    expect(shellV3Live()).toBe(false);
    vi.stubEnv("UNIFIED_HOME", "1");
    vi.stubEnv("SHELL_V3", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-9");
    expect(shellV3Live()).toBe(true);
    expect(shellV3OpenTo("user-1")).toBe(false);
    expect(shellV3OpenTo("user-9")).toBe(true);
  });
});

describe("GET /api/today/needs-you — the list", () => {
  it("is empty with a zero count when nothing needs the user", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const body = res.json() as NeedsYouResponse;
    expect(body.items).toEqual([]);
    expect(body.needsYouCount).toBe(0);
    expect(body.incomplete).toEqual([]);
  });

  it("ranks every source into one list with one count, deduped by thread", async () => {
    seedEverything();
    const body = (await get()).json() as NeedsYouResponse;
    expect(body.items.map(({ id }) => id)).toEqual([
      "replyDeadline:quote-due",
      "pushMail:push-unread",
      "pushMail:push-reply",
      "meeting:meet-1",
      "approval:pa-send",
      "approval:pa-plain",
      "replyDeadline:quote-undated",
      "account:linked-naver",
      "account:linked-work",
    ]);
    expect(body.needsYouCount).toBe(body.items.length);
    expect(body.incomplete).toEqual([]);
    expect(Date.parse(body.generatedAt)).not.toBeNaN();
  });

  it("gives each row its action, deep link, why and account", async () => {
    seedEverything();
    const items = new Map(((await get()).json() as NeedsYouResponse).items.map((i) => [i.id, i]));
    expect(items.get("replyDeadline:quote-due")).toMatchObject({
      kind: "replyDeadline",
      sourceId: "quote-due",
      title: "Quote for 40 units",
      why: "Overdue: Today 17:00",
      primaryAction: "reply",
      href: "/email/quote-due",
      overdue: true,
      inboxAccountId: null,
      inboxLabel: "me@gmail.com",
    });
    expect(items.get("pushMail:push-unread")).toMatchObject({
      primaryAction: "open",
      why: "From your investor",
      inboxAccountId: null,
    });
    expect(items.get("pushMail:push-reply")).toMatchObject({
      primaryAction: "reply",
      inboxAccountId: "linked-work",
      inboxLabel: "me@work.com",
      href: "/email/push-reply",
    });
    expect(items.get("meeting:meet-1")).toMatchObject({ primaryAction: "respond" });
    expect(items.get("approval:pa-send")).toMatchObject({
      title: "Re: Contract",
      why: "They asked for the signed copy.",
      primaryAction: "review",
      href: "/assistant/approvals",
      // The source mail's account, read from the user's own row.
      inboxAccountId: "linked-work",
      inboxLabel: "me@work.com",
    });
    expect(items.get("approval:pa-plain")).toMatchObject({
      title: "Planning",
      inboxAccountId: null,
    });
    expect(items.get("replyDeadline:quote-undated")).toMatchObject({
      primaryAction: "setDeadline",
      inboxAccountId: "linked-work",
      at: null,
    });
    expect(items.get("account:linked-work")).toMatchObject({
      primaryAction: "reconnect",
      href: "/settings/accounts",
      title: "me@work.com",
    });
    expect(items.get("account:linked-naver")).toMatchObject({ primaryAction: "checkAccount" });
  });

  it("names the sender and lane of a mail row, and drops answered mail only under PEOPLE_HOME", async () => {
    seedEverything();
    emails.push(email({ id: "push-answered", needsReply: true, repliedAt: hoursAgo(1) }));
    laneIds.set("PUSH", [...(laneIds.get("PUSH") ?? []), "push-answered"]);
    laneReasons.set("quote-due", "asked for a quote");
    const read = async () =>
      new Map(((await get()).json() as NeedsYouResponse).items.map((i) => [i.id, i]));
    const before = await read();
    expect(before.has("pushMail:push-answered")).toBe(true);
    // Closed, the answer is the one SHELL_V3 always gave: no new field on any row,
    // no reminder read, nothing more selected.
    const FIELDS =
      "at href id inboxAccountId inboxLabel kind overdue primaryAction sourceId title why";
    for (const row of before.values()) expect(Object.keys(row).sort().join(" ")).toBe(FIELDS);
    const { prisma } = await import("../db.js");
    expect(prisma.reminder.findMany).not.toHaveBeenCalled();
    for (const [query] of vi.mocked(prisma.emailMessage.findMany).mock.calls) {
      expect(query?.select?.repliedAt ?? false).toBe(false);
    }
    process.env.PEOPLE_HOME = "true";
    try {
      const after = await read();
      expect(after.has("pushMail:push-answered")).toBe(false);
      expect(after.has("pushMail:push-reply")).toBe(true);
      expect(after.get("replyDeadline:quote-due")?.tier).toBe("PUSH");
      expect(after.get("pushMail:push-reply")).toMatchObject({
        from: "Someone <someone@example.com>",
        tier: "PUSH",
      });
      // "Remind me later": gone until the reminder fires.
      reminders.push({ description: "From: Someone\nOpen: /email/push-reply" });
      expect((await read()).has("pushMail:push-reply")).toBe(false);
      delete process.env.PEOPLE_HOME;
      expect((await read()).has("pushMail:push-reply")).toBe(true);
    } finally {
      reminders.length = 0;
      delete process.env.PEOPLE_HOME;
    }
  });

  it("under PEOPLE_HOME, a mail answered in Gmail or a request that is closed leaves the PUSH rows", async () => {
    const sent = (id: string, over: Partial<(typeof sentMails)[number]> = {}) =>
      sentMails.push({
        userId: "user-1",
        threadId: `thread-${id}`,
        inbox: "primary",
        to: "Someone <Someone@example.com>",
        sentAt: hoursAgo(0.5),
        origin: null,
        ...over,
      });
    const ids = ["in-gmail", "forwarded", "auto", "before", "other-account", "closed", "just-now"];
    for (const id of ids) {
      emails.push(
        email({
          id,
          needsReply: true,
          ...(id === "closed" && { gmailCustomerReplyVerifiedAt: hoursAgo(0.5) }),
        }),
      );
    }
    laneIds.set("PUSH", ids);
    sent("in-gmail");
    sent("forwarded", { to: "colleague@example.com" });
    sent("auto", { origin: "auto_reply" });
    sent("before", { sentAt: hoursAgo(2) });
    sent("other-account", { inbox: "linked-work" });
    // The quote is found delivered in this very read.
    foundAnswered.push("just-now");
    const read = async () =>
      ((await get()).json() as NeedsYouResponse).items.map(({ sourceId }) => sourceId).sort();
    try {
      expect(await read()).toEqual([...ids].sort());
      process.env.PEOPLE_HOME = "true";
      expect(await read()).toEqual(["auto", "before", "forwarded", "other-account"]);
    } finally {
      sentMails.length = 0;
      foundAnswered.length = 0;
      delete process.env.PEOPLE_HOME;
    }
  });

  it("under PEOPLE_HOME, says that a quote request was answered and the quote is still owed", async () => {
    seedEverything();
    const listed = await customerReplies("user-1", new Date(NOW));
    listed.replies[0].quoteStatus = "awaitingQuote";
    customerReplies.mockResolvedValue(listed);
    const row = async () =>
      ((await get()).json() as NeedsYouResponse).items.find((i) => i.sourceId === "quote-due");
    expect(await row()).not.toHaveProperty("quoteStatus");
    process.env.PEOPLE_HOME = "true";
    try {
      expect((await row())?.quoteStatus).toBe("awaitingQuote");
    } finally {
      delete process.env.PEOPLE_HOME;
    }
  });

  describe("HOME_QUEUE_MINE_ENABLED", () => {
    const own = (id: string, hours: number, over: Partial<EmailRow> = {}) => {
      const row = email({ id, receivedAt: hoursAgo(hours), isRead: true, ...over });
      emails.push(row);
      return { ...row, reason: "answer" };
    };
    const kinds = async (query = "&own=1"): Promise<NeedsYouResponse> =>
      (await get(`/api/today/needs-you?lang=en${query}`)).json();
    beforeEach(() => {
      process.env.PEOPLE_HOME = "true";
      process.env.HOME_QUEUE_MINE_ENABLED = "true";
    });
    afterEach(() => {
      delete process.env.PEOPLE_HOME;
      delete process.env.HOME_QUEUE_MINE_ENABLED;
      queueMine.mockReset();
      queueMine.mockResolvedValue([]);
      reminders.length = 0;
      sentMails.length = 0;
    });

    it("is not read while the flag, or the People home under it, is off", async () => {
      queueMine.mockResolvedValue([own("q1", 1)]);
      delete process.env.HOME_QUEUE_MINE_ENABLED;
      expect((await kinds()).items).toEqual([]);
      process.env.HOME_QUEUE_MINE_ENABLED = "true";
      delete process.env.PEOPLE_HOME;
      expect((await kinds()).items).toEqual([]);
      expect(queueMine).not.toHaveBeenCalled();
    });

    it("is never sent to a client that does not say it knows the kind", async () => {
      queueMine.mockResolvedValue([own("q1", 1)]);
      const { items, needsYouCount } = await kinds("");
      expect([items, needsYouCount]).toEqual([[], 0]);
      expect(queueMine).not.toHaveBeenCalled();
      expect((await kinds()).needsYouCount).toBe(1);
    });

    it("lists five at most, newest first, below the urgent mail, and counts them", async () => {
      emails.push(email({ id: "push-old", needsReply: true, receivedAt: hoursAgo(60) }));
      laneIds.set("PUSH", ["push-old"]);
      queueMine.mockResolvedValue(["a", "b", "c", "d", "e", "f"].map((id, i) => own(id, i + 1)));
      const { items, needsYouCount } = await kinds();
      expect(items.map(({ sourceId }) => sourceId)).toEqual(["push-old", "a", "b", "c", "d", "e"]);
      expect(needsYouCount).toBe(6);
      expect(items[1]).toMatchObject({
        id: "queueMail:a",
        kind: "queueMail",
        tier: "QUEUE",
        primaryAction: "reply",
        why: "Waiting for your answer.",
        from: "Someone <someone@example.com>",
      });
    });

    it("an answered or put-off mail leaves, and never takes another's place", async () => {
      sentMails.push({
        userId: "user-1",
        threadId: "thread-gmail",
        inbox: "primary",
        to: "someone@example.com",
        sentAt: hoursAgo(0.5),
        origin: null,
      });
      reminders.push({ description: "From: Someone\nOpen: /email/later" });
      queueMine.mockResolvedValue([
        own("gmail", 1),
        own("later", 1),
        ...["a", "b", "c", "d", "e"].map((id, i) => own(id, i + 2)),
      ]);
      expect((await kinds()).items.map(({ sourceId }) => sourceId)).toEqual([
        "a",
        "b",
        "c",
        "d",
        "e",
      ]);
    });

    it("a failed read costs the rest nothing and puts no error on Home", async () => {
      emails.push(email({ id: "push-1", needsReply: true }));
      laneIds.set("PUSH", ["push-1"]);
      queueMine.mockRejectedValue(new Error("down"));
      const { items, incomplete } = await kinds();
      expect(items.map(({ sourceId }) => sourceId)).toEqual(["push-1"]);
      expect(incomplete).toEqual([]);
    });
  });

  it("never lists QUEUE, and reads PUSH / MEETING inside Today's window without handled mail", async () => {
    await get();
    const lanes = pageEmailIdsInLane.mock.calls.map(([query]) => query.lane).sort();
    expect(lanes).toEqual(["MEETING", "PUSH"]);
    for (const [query] of pageEmailIdsInLane.mock.calls) {
      expect(query.userId).toBe("user-1");
      expect(query.hideHandled).toBe(true);
      const cutoff = query.receivedSince?.getTime() ?? 0;
      expect(Math.abs(NOW - 72 * 3_600_000 - cutoff)).toBeLessThan(60_000);
    }
  });

  it("leaves mail whose moment has passed out of the PUSH rows only", async () => {
    seedEverything();
    const shown = async () =>
      ((await get()).json() as NeedsYouResponse).items.map(({ id }) => id).sort();
    const before = await shown();
    expect(before).toEqual(expect.arrayContaining(["pushMail:push-unread", "meeting:meet-1"]));
    endedMailIds.mockResolvedValueOnce(["push-unread", "meet-1"]);
    expect(await shown()).toEqual(before.filter((id) => id !== "pushMail:push-unread"));
  });

  it("asks once more when ended mail fills the room, so that no open mail is missed", async () => {
    const { NEEDS_YOU_LANE_SCAN } = await import("../routes/today-needs-you.js");
    seedEverything();
    const ended = Array.from({ length: 2 * NEEDS_YOU_LANE_SCAN }, (_, at) => `old-${at}`);
    endedMailIds.mockResolvedValueOnce(ended);
    const usual = pageEmailIdsInLane.getMockImplementation();
    pageEmailIdsInLane.mockImplementation(async ({ lane, leaveOut, take }: LaneQuery) => {
      const all = lane === "PUSH" ? [...ended, "push-unread"] : [];
      const ids = all.filter((id) => !leaveOut?.includes(id)).slice(0, take);
      return { ids, total: ids.length };
    });
    const ids = ((await get()).json() as NeedsYouResponse).items.map(({ id }) => id);
    if (usual) pageEmailIdsInLane.mockImplementation(usual);
    expect(ids).toContain("pushMail:push-unread");
  });

  it("narrows every source to one account with ?inbox=", async () => {
    seedEverything();
    const body = (
      await get("/api/today/needs-you?inbox=linked-work&lang=en")
    ).json() as NeedsYouResponse;
    expect(body.items.map(({ id }) => id)).toEqual([
      "pushMail:push-reply",
      "approval:pa-send",
      "replyDeadline:quote-undated",
      "account:linked-work",
    ]);
    expect(body.items.every(({ inboxAccountId }) => inboxAccountId === "linked-work")).toBe(true);
    const lanes = pageEmailIdsInLane.mock.calls.map(([query]) => query.scope);
    expect(lanes).toEqual([
      { kind: "linked", id: "linked-work" },
      { kind: "linked", id: "linked-work" },
    ]);
  });

  it("narrows to the primary account with ?inbox=primary", async () => {
    seedEverything();
    const body = (
      await get("/api/today/needs-you?inbox=primary&lang=en")
    ).json() as NeedsYouResponse;
    expect(body.items.map(({ id }) => id)).toEqual([
      "replyDeadline:quote-due",
      "pushMail:push-unread",
      "meeting:meet-1",
    ]);
  });

  it("answers 404 for an account that is not the caller's, reading nothing", async () => {
    seedEverything();
    const res = await get("/api/today/needs-you?inbox=linked-foreign");
    expect(res.statusCode).toBe(404);
    expect(customerReplies).not.toHaveBeenCalled();
    expect(pageEmailIdsInLane).not.toHaveBeenCalled();
    expect((await get("/api/today/needs-you?inbox=no-such-id")).statusCode).toBe(404);
  });

  it("keeps answering when a source fails, and names it in incomplete", async () => {
    seedEverything();
    customerReplies.mockRejectedValue(new Error("gmail down"));
    accountHealth.mockRejectedValue(new Error("db down"));
    const res = await get();
    expect(res.statusCode).toBe(200);
    const body = res.json() as NeedsYouResponse;
    expect(body.incomplete).toEqual(["replyDeadline", "account"]);
    // Without the deadline row, the PUSH mail of its thread shows instead.
    expect(body.items.map(({ id }) => id)).toEqual([
      "pushMail:push-dup",
      "pushMail:push-unread",
      "pushMail:push-reply",
      "meeting:meet-1",
      "approval:pa-send",
      "approval:pa-plain",
    ]);
    // No account list: ids still travel, labels are unknown.
    expect(body.items.find(({ id }) => id === "pushMail:push-reply")).toMatchObject({
      inboxAccountId: "linked-work",
      inboxLabel: null,
    });
    expect(body.needsYouCount).toBe(6);
  });
});

describe("GET /api/today/needs-you — account labels", () => {
  it("names each row's account with the user's own label, else its address", async () => {
    seedEverything();
    ownLabels.primary = "Personal";
    ownLabels.linked = [
      { id: "linked-work", label: "Work" },
      { id: "linked-naver", label: "   " },
    ];
    const items = new Map(((await get()).json() as NeedsYouResponse).items.map((i) => [i.id, i]));
    expect(items.get("replyDeadline:quote-due")?.inboxLabel).toBe("Personal");
    expect(items.get("pushMail:push-reply")?.inboxLabel).toBe("Work");
    expect(items.get("approval:pa-send")?.inboxLabel).toBe("Work");
    // A blank label is no label: the address stands in.
    const naver = items.get("account:linked-naver");
    expect(naver?.inboxLabel).not.toBe("   ");
    expect(naver?.inboxLabel).toBe(naver?.title);
    // The account row's title stays the address, so the user knows which one to fix.
    expect(items.get("account:linked-work")).toMatchObject({
      title: "me@work.com",
      inboxLabel: "Work",
    });
  });

  it("falls back to addresses when the labels cannot be read, without marking a source incomplete", async () => {
    seedEverything();
    ownLabels.primary = "Personal";
    labelsFail = true;
    const body = (await get()).json() as NeedsYouResponse;
    expect(body.incomplete).toEqual([]);
    expect(body.items.find(({ id }) => id === "replyDeadline:quote-due")?.inboxLabel).toBe(
      "me@gmail.com",
    );
  });
});

describe("labelsOf", () => {
  it("prefers a non-blank own label and skips accounts with neither", async () => {
    const { labelsOf } = await import("../routes/today-needs-you.js");
    const entry = (id: string | null, email: string | null): AccountHealthEntry => ({
      id,
      email,
      provider: "GOOGLE",
      kind: id ? "linked" : "primary",
      status: "ok",
      lastSyncedAt: null,
      errorCode: null,
      errorAt: null,
      action: null,
    });
    const labels = labelsOf(
      [entry(null, "me@gmail.com"), entry("a", "a@x.com"), entry("b", null), entry("c", null)],
      new Map<string | null, string>([
        [null, " Home "],
        ["a", ""],
        ["c", "Shared"],
      ]),
    );
    expect([...labels]).toEqual([
      [null, "Home"],
      ["a", "a@x.com"],
      ["c", "Shared"],
    ]);
    expect(labelsOf([entry(null, "me@gmail.com")]).get(null)).toBe("me@gmail.com");
  });
});

describe("rankNeedsYou", () => {
  it("sorts deadlines soonest first, everything else newest first, ids breaking ties", async () => {
    const { rankNeedsYou } = await import("../routes/today-needs-you.js");
    const item = (id: string, at: string | null) => ({
      id,
      kind: "pushMail" as const,
      sourceId: id,
      title: id,
      why: "",
      inboxAccountId: null,
      inboxLabel: null,
      primaryAction: "open" as const,
      href: `/email/${id}`,
      at,
      overdue: false,
    });
    const ranked = rankNeedsYou([
      { group: "pushMail", threadKey: null, item: item("b", "2026-12-15T10:00:00.000Z") },
      { group: "pushMail", threadKey: null, item: item("a", "2026-12-15T10:00:00.000Z") },
      { group: "pushMail", threadKey: null, item: item("c", "2026-12-15T11:00:00.000Z") },
      { group: "datedDeadline", threadKey: "t", item: item("late", "2026-12-15T18:00:00.000Z") },
      { group: "datedDeadline", threadKey: null, item: item("soon", "2026-12-15T09:00:00.000Z") },
      { group: "pushMail", threadKey: "t", item: item("same-thread", "2026-12-15T12:00:00.000Z") },
      { group: "account", threadKey: null, item: item("acct", null) },
      { group: "pushMail", threadKey: null, item: item("a", "2026-12-15T10:00:00.000Z") },
    ]);
    expect(ranked.map(({ id }) => id)).toEqual(["soon", "late", "c", "a", "b", "acct"]);
  });
});
