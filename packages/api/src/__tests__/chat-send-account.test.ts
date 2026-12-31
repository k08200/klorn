/**
 * A mail prepared in chat leaves from the account the mail it is about came to.
 * The whole way, only the model, the database and Gmail made up: the question
 * (with what is open on screen) -> the model's draft -> the stored draft -> the
 * approved send.
 */

import Fastify from "fastify";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { mintReceipt, sendEmailPayloadHash } from "../judge/attention-floor.js";

type Row = Record<string, unknown>;
const store = vi.hoisted(() => ({
  emails: [] as Record<string, unknown>[],
  sent: [] as Record<string, unknown>[],
  accounts: [] as Record<string, unknown>[],
  pending: [] as Record<string, unknown>[],
  /** The Google connections. */
  tokens: [] as Record<string, unknown>[],
}));

/** Equality, OR and { in } are all these lookups use. */
const matches = vi.hoisted(() => {
  const check = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (key === "OR") return (want as Record<string, unknown>[]).some((w) => check(row, w));
      if (want && typeof want === "object" && "in" in want) {
        return (want as { in: unknown[] }).in.includes(row[key]);
      }
      return row[key] === want;
    });
  return check;
});

vi.mock("../db.js", () => {
  const table = (rows: () => Row[]) => ({
    findFirst: vi.fn(async ({ where }: { where: Row }) => {
      return rows().find((row) => matches(row, where)) ?? null;
    }),
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      rows().filter((row) => matches(row, where)),
    ),
  });
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ id: "u1", sessionsInvalidatedAt: null })) },
    device: { findUnique: vi.fn(async () => ({ id: "d1" })), update: vi.fn(async () => ({})) },
    conversation: {
      findFirst: vi.fn(async () => ({ id: "c1", userId: "u1", title: "t" })),
      update: vi.fn(async () => ({})),
    },
    message: { findMany: vi.fn(async () => []), create: vi.fn(async () => ({ id: "m1" })) },
    emailMessage: table(() => store.emails),
    sentMessage: table(() => store.sent),
    linkedInboxAccount: table(() => store.accounts),
    userToken: table(() => store.tokens),
    pendingAction: {
      ...table(() => store.pending),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: `pa-${store.pending.length + 1}`, status: "PENDING", ...data };
        store.pending.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const rows = store.pending.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      }),
    },
    $transaction: vi.fn(async (steps: Promise<unknown>[]) => Promise.all(steps)),
  };
  return { prisma, db: prisma };
});
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: async () => {},
  requireEntitled: async () => {},
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../judge/attention-mirror.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../judge/attention-mirror.js")>()),
  upsertAttentionForPendingAction: vi.fn(async () => {}),
  bulkResolveAttentionForPendingActions: vi.fn(async () => {}),
}));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("../mail/gmail.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/gmail.js")>()),
  sendEmail,
  markEmailReplied: vi.fn(async () => {}),
}));
const recordSentMessage = vi.hoisted(() => vi.fn(async (_user: string, _row: unknown) => {}));
vi.mock("../mail/sent-messages.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/sent-messages.js")>()),
  recordSentMessage,
}));

/** The model: writes these drafts, checked by the real validator as the engine does. */
let drafts: Row[] = [];
let refusals: string[] = [];
vi.mock("../agentcore/chat-engine.js", () => ({
  runChatTurn: async (opts: {
    userId: string;
    sendContext?: never;
    viewContext: string | null;
  }) => {
    seen = opts.viewContext;
    const { validateSendProposal } = await import("../agentcore/chat-mail-send.js");
    const proposals = [];
    for (const draft of drafts) {
      const checked = await validateSendProposal(opts.userId, draft, opts.sendContext);
      if (checked.ok) proposals.push(checked.proposal);
      else refusals.push(checked.error);
    }
    return { reply: "ok", eventDraft: null, proposals };
  },
}));
let seen: string | null = null;

const mail = (over: Row) => ({
  userId: "u1",
  gmailId: `g-${over.id}`,
  threadId: `t-${over.id}`,
  from: "Kim <kim@shop.example>",
  subject: "Quote",
  summary: null,
  snippet: "",
  receivedAt: new Date("2026-12-30T10:00:00Z"),
  linkedInboxAccountId: null,
  ...over,
});
const account = (id: string, over: Row = {}) => ({
  id,
  userId: "u1",
  email: `${id}@example.com`,
  provider: "GOOGLE",
  needsReconnect: false,
  ...over,
});
const draft = { to: "kim@shop.example", subject: "Re: Quote", body: "Here it is." };

beforeAll(async () => {
  await import("../routes/chat-conversations.js");
  await import("../agentcore/tool-executor.js");
}, 180_000);

beforeEach(() => {
  vi.clearAllMocks();
  sendEmail.mockResolvedValue({ success: true, messageId: "sent-1", threadId: null });
  store.emails = [
    mail({ id: "main-mail" }),
    mail({ id: "work-mail", linkedInboxAccountId: "work" }),
    mail({ id: "shop-mail", linkedInboxAccountId: "shop" }),
    mail({ id: "foreign", userId: "u2", linkedInboxAccountId: "theirs" }),
  ];
  store.sent = [
    {
      userId: "u1",
      threadId: "t-waiting",
      to: "kim@shop.example",
      subject: "Quote",
      sentAt: new Date("2026-12-25T10:00:00Z"),
      inbox: "work",
    },
  ];
  store.accounts = [account("work"), account("shop"), account("theirs", { userId: "u2" })];
  store.pending = [];
  store.tokens = [{ id: "token", userId: "u1", provider: "google" }];
  drafts = [draft];
  refusals = [];
  seen = null;
});

async function ask(context?: unknown) {
  const { chatConversationRoutes } = await import("../routes/chat-conversations.js");
  const app = Fastify();
  await app.register(chatConversationRoutes, { prefix: "/api/chat" });
  const token = signToken({ userId: "u1", email: "t@e.com" });
  const res = await app.inject({
    method: "POST",
    url: "/api/chat/conversations/c1/messages",
    headers: { authorization: `Bearer ${token}` },
    payload: { text: "Answer this", ...(context ? { context } : {}) },
  });
  await app.close();
  expect(res.statusCode).toBe(200);
  return store.pending.at(-1)?.toolArgs as Row | undefined;
}

/** What the approve route does with the stored draft; answers the account it left from. */
async function approve(args: Row) {
  const { executeToolCall } = await import("../agentcore/tool-executor.js");
  const receipt = mintReceipt({
    action: "send_email",
    inputHash: "",
    payloadHash: sendEmailPayloadHash(args as { to: string; subject: string; body: string }),
    target: String(args.to),
    approvedAt: new Date("2026-12-30T11:00:00Z"),
    approvedBy: "u1",
  });
  const result = JSON.parse(await executeToolCall("u1", "send_email", args, receipt)) as {
    error?: string;
  };
  const call = sendEmail.mock.calls.at(-1);
  return {
    error: result.error,
    from: call ? (call[5].linkedInboxAccountId ?? "primary") : null,
    recorded: (recordSentMessage.mock.calls.at(-1)?.[1] as { inbox?: string } | undefined)?.inbox,
  };
}
const from = (id: string) => ({ error: undefined, from: id, recorded: id });

describe("the account of a mail prepared in chat", () => {
  it("is the open mail's when the model names no mail, which then counts as answered", async () => {
    const args = await ask({ emailId: "work-mail" });
    expect(args).toMatchObject({ in_reply_to_email_id: "work-mail", from_inbox: "work" });
    expect(await approve(args as Row)).toEqual(from("work"));
  });

  it("is the open mail's for a new mail or a forward too, answering nothing", async () => {
    for (const other of [
      { ...draft, to: "lee@other.example", subject: "Fwd: Quote" },
      { ...draft, subject: "Lunch on Friday?" },
    ]) {
      drafts = [other];
      const args = await ask({ emailId: "work-mail" });
      expect(args).toEqual({ ...other, from_inbox: "work" });
      expect(await approve(args as Row)).toEqual(from("work"));
    }
  });

  it("is the one the unanswered mail was sent from, and the model is told of that mail", async () => {
    const args = await ask({ threadId: "t-waiting" });
    expect(seen).toContain("a mail the user sent");
    expect(args).toEqual({ ...draft, from_inbox: "work" });
    expect(await approve(args as Row)).toEqual(from("work"));
  });

  it("is that of a conversation with received mail", async () => {
    expect(await ask({ threadId: "t-shop-mail" })).toMatchObject({ from_inbox: "shop" });
  });

  it("follows the mail the model names, also when another one is open", async () => {
    drafts = [{ ...draft, in_reply_to_email_id: "shop-mail" }];
    const args = await ask({ emailId: "work-mail" });
    expect(args).toMatchObject({ in_reply_to_email_id: "shop-mail", from_inbox: "shop" });
    expect(await approve(args as Row)).toEqual(from("shop"));
    drafts = [{ ...draft, in_reply_to_email_id: "main-mail" }];
    const main = await ask({ emailId: "work-mail" });
    expect(main).toEqual({ ...draft, in_reply_to_email_id: "main-mail" });
    expect(await approve(main as Row)).toEqual(from("primary"));
  });

  it("is the main one when no mail is open and none is named", async () => {
    for (const context of [undefined, { briefing: true }]) {
      const args = await ask(context);
      expect(args).toEqual(draft);
      expect(await approve(args as Row)).toEqual(from("primary"));
    }
  });

  it("is never what the model writes", async () => {
    drafts = [{ ...draft, from_inbox: "shop" }];
    expect(await ask({ emailId: "work-mail" })).toMatchObject({ from_inbox: "work" });
    store.pending = [];
    expect(await ask()).toEqual(draft);
  });

  it("needs a named mail when the selected ones came to different accounts", async () => {
    expect(await ask({ emailIds: ["work-mail", "shop-mail"] })).toBeUndefined();
    expect(refusals[0]).toContain("different accounts");
    store.emails.push(mail({ id: "work-2", linkedInboxAccountId: "work" }));
    expect(await ask({ emailIds: ["work-mail", "work-2"] })).toMatchObject({ from_inbox: "work" });
  });

  it("stays with a draft that is rewritten after the mail was closed", async () => {
    await ask({ emailId: "work-mail" });
    drafts = [{ ...draft, body: "Softer." }];
    const args = await ask();
    expect(args).toMatchObject({
      body: "Softer.",
      in_reply_to_email_id: "work-mail",
      from_inbox: "work",
    });
    expect(store.pending.map(({ status }) => status)).toEqual(["REJECTED", "PENDING"]);
    // Asked about another mail, the draft follows that one.
    store.sent.push({ ...store.sent[0], threadId: "t-main", inbox: "primary" });
    expect(await ask({ threadId: "t-main" })).toEqual({ ...draft, body: "Softer." });
  });
});

describe("a person without Google", () => {
  beforeEach(() => {
    store.tokens = [{ id: "token", userId: "u2", provider: "google" }];
  });

  it("sends a new mail from their first account that can", async () => {
    store.accounts = [
      account("closed", { provider: "IMAP", needsReconnect: false }),
      account("old", { needsReconnect: true }),
      account("work", { provider: "OUTLOOK", needsReconnect: false }),
    ];
    expect(await ask()).toMatchObject({ from_inbox: "work" });
  });

  it("is told so when no account can, and nothing is prepared", async () => {
    store.accounts = [account("closed", { provider: "IMAP", needsReconnect: false })];
    expect(await ask()).toBeUndefined();
    expect(refusals.at(-1)).toContain("No account that can send mail is connected");
  });

  it("never answers a mail of the main account from another one", async () => {
    store.sent.push({ ...store.sent[0], threadId: "t-main", inbox: "primary" });
    expect(await ask({ threadId: "t-main" })).toBeUndefined();
    expect(refusals.at(-1)).toContain("Google is not connected");
  });
});

describe("an account that cannot send", () => {
  it("prepares nothing, with the reason, instead of using the main account", async () => {
    store.accounts = [account("work", { needsReconnect: true })];
    expect(await ask({ emailId: "work-mail" })).toBeUndefined();
    expect(refusals[0]).toContain("work@example.com needs to be reconnected");
    drafts = [{ ...draft, in_reply_to_email_id: "work-mail" }];
    expect(await ask()).toBeUndefined();

    drafts = [draft];
    store.accounts = [account("work", { provider: "IMAP" })];
    expect(await ask({ threadId: "t-waiting" })).toBeUndefined();
    store.accounts = [];
    expect(await ask({ threadId: "t-waiting" })).toBeUndefined();
    expect(refusals.at(-1)).toContain("no longer connected");
  });

  it("prepares nothing about a mail that is gone or somebody else's", async () => {
    for (const context of [{ emailId: "foreign" }, { emailId: "gone" }, { threadId: "t-gone" }]) {
      expect(await ask(context)).toBeUndefined();
      expect(refusals.at(-1)).toContain("could not be found");
    }
  });

  it("refuses an approved draft whose account was disconnected in between", async () => {
    const args = (await ask({ emailId: "work-mail" })) as Row;
    // Its mail goes with the account (onDelete: Cascade).
    store.accounts = [];
    store.emails = store.emails.filter((row) => row.linkedInboxAccountId !== "work");
    expect(await approve(args)).toMatchObject({
      error: expect.stringContaining("no longer connected"),
      from: null,
    });
    // A draft from before the account was stored on it.
    const { from_inbox: _account, ...old } = args;
    expect(await approve(old)).toMatchObject({ error: expect.any(String), from: null });
    // Another user's account on a stored draft is no account.
    expect(await approve({ ...draft, from_inbox: "theirs" })).toMatchObject({ from: null });
  });

  it("still sends from the account when only the answered mail is gone", async () => {
    const args = (await ask({ emailId: "work-mail" })) as Row;
    store.emails = [];
    expect(await approve(args)).toEqual(from("work"));
  });
});
