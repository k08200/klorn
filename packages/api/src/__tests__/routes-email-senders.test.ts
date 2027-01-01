/**
 * /api/email/senders (docs/design/mail-cleanup-actions.md, PR5): unsubscribe for
 * every provider, "unsubscribe + archive existing" in one confirmation (decision 5),
 * and the Subscriptions bulk unsubscribe (decision 11: ≤20 senders, one-click
 * only, the existing caps). Dark (byte-identical to an unregistered route, even
 * unauthenticated) while MAIL_CLEANUP_ENABLED or LIST_UNSUBSCRIBE_ALL_PROVIDERS is
 * off; the bulk route also while BULK_UNSUBSCRIBE_ENABLED is off.
 *
 * Prisma runs against a small in-memory fake, so the owner scoping, the plan
 * (created, consumed once, linked to its batch) and the ledger rows are exercised,
 * not only asserted on. The provider calls, the one-click POST, the caps and the
 * mail action runner are the seams.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

interface Row {
  id: string;
  userId: string;
  gmailId: string;
  from: string;
  fromAddress: string | null;
  linkedInboxAccountId: string | null;
  receivedAt: Date;
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
  listUnsubscribeOneClick: boolean;
}

type Where = Record<string, unknown>;
type Plan = Record<string, unknown> & { id: string; userId: string };
type Batch = Record<string, unknown> & { id: string; userId: string; items: unknown[] };

const store = vi.hoisted(() => ({
  rows: [] as Row[],
  plans: [] as Plan[],
  batches: [] as Batch[],
  receipts: [] as Array<Record<string, unknown>>,
  blocks: [] as Array<Record<string, unknown> & { id: string; userId: string }>,
  rules: [] as Array<Record<string, unknown> & { id: string; userId: string }>,
  /** The next block write throws (a database failure after the unsubscribe). */
  failBlockWrite: false,
}));
const m = vi.hoisted(() => ({
  oneClick: vi.fn(),
  sendEmail: vi.fn(),
  mailActionsFor: vi.fn(),
  resolve: vi.fn(),
  execute: vi.fn(),
  reserve: vi.fn(),
  note: vi.fn(),
  bearer: vi.fn(),
  canSend: vi.fn(),
}));

function matchValue(value: unknown, cond: unknown): boolean {
  // An unset column reads as null, as Postgres would store it.
  if (cond === null) return value === null || value === undefined;
  if (typeof cond !== "object" || cond instanceof Date) return value === cond;
  const c = cond as Record<string, unknown>;
  if ("not" in c) return value !== c.not;
  if ("in" in c) return (c.in as unknown[]).includes(value);
  if ("startsWith" in c)
    return typeof value === "string" && value.startsWith(c.startsWith as string);
  if ("lt" in c) return value instanceof Date && value < (c.lt as Date);
  if ("gt" in c) return value instanceof Date && value > (c.gt as Date);
  throw new Error(`fake prisma: unsupported condition ${JSON.stringify(cond)}`);
}

function matches(row: Record<string, unknown>, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Where[]).some((w) => matches(row, w));
    return matchValue(row[key], cond);
  });
}

const newestFirst = (a: Row, b: Row) => b.receivedAt.getTime() - a.receivedAt.getTime();
let ids = 0;
const nextId = (prefix: string) => `${prefix}-${++ids}`;

vi.mock("../db.js", () => {
  const prisma = {
    userToken: { findFirst: vi.fn(async () => null) },
    emailMessage: {
      findFirst: vi.fn(async (args: { where: Where }) => {
        const hits = store.rows.filter((r) => matches(r as never, args.where)).sort(newestFirst);
        return hits[0] ?? null;
      }),
      findMany: vi.fn(async () => []),
      groupBy: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    linkedInboxAccount: {
      findFirst: vi.fn(async (args: { where: { id: string; userId: string } }) =>
        args.where.userId === "user-1" && args.where.id === "acct-imap"
          ? { id: "acct-imap", email: "me@naver.example", provider: "NAVER" }
          : args.where.userId === "user-1" && args.where.id === "acct-ol"
            ? { id: "acct-ol", email: "me@outlook.example", provider: "OUTLOOK" }
            : null,
      ),
      findMany: vi.fn(async (args: { where: { userId: string } }) =>
        args.where.userId === "user-1" ? [{ id: "acct-imap", provider: "NAVER" }] : [],
      ),
    },
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        plan: "FREE",
        role: "USER",
        email: "me@gmail.example",
      })),
    },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
    sendReceipt: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        store.receipts.push(args.data);
        return { id: `rcpt-${store.receipts.length}` };
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    mailActionPlan: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        const plan = { id: nextId("plan"), createdAt: new Date(), ...args.data } as Plan;
        store.plans.push(plan);
        return { id: plan.id };
      }),
      findFirst: vi.fn(
        async (args: { where: Where }) => store.plans.find((p) => matches(p, args.where)) ?? null,
      ),
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async (args: { where: Where; data: Record<string, unknown> }) => {
        const hit = store.plans.filter((p) => matches(p, args.where));
        for (const plan of hit) Object.assign(plan, args.data);
        return { count: hit.length };
      }),
    },
    mailActionBatch: {
      create: vi.fn(
        async (args: {
          data: Record<string, unknown> & { items?: { createMany: { data: unknown[] } } };
        }) => {
          const { items, ...data } = args.data;
          const batch = {
            id: nextId("batch"),
            ...data,
            items: items?.createMany.data ?? [],
          } as Batch;
          store.batches.push(batch);
          return { id: batch.id };
        },
      ),
      findFirst: vi.fn(
        async (args: { where: Where }) => store.batches.find((b) => matches(b, args.where)) ?? null,
      ),
    },
    // The real sender-blocks service writes through these (alsoBlock).
    senderBlock: {
      findFirst: vi.fn(
        async (args: { where: Where }) => store.blocks.find((b) => matches(b, args.where)) ?? null,
      ),
      count: vi.fn(
        async (args: { where: Where }) => store.blocks.filter((b) => matches(b, args.where)).length,
      ),
      upsert: vi.fn(
        async (args: {
          where: { userId_scope_value: Record<string, unknown> };
          create: Record<string, unknown> & { userId: string };
          update: Record<string, unknown>;
        }) => {
          if (store.failBlockWrite) throw new Error("connection reset while writing the block");
          const existing = store.blocks.find((b) => matches(b, args.where.userId_scope_value));
          if (existing) return Object.assign(existing, args.update);
          const block = {
            id: nextId("blk"),
            appliedCount: 0,
            lastAppliedAt: null,
            createdAt: new Date(),
            ...args.create,
          };
          store.blocks.push(block);
          return block;
        },
      ),
    },
    emailRule: {
      findMany: vi.fn(async (args: { where: Where }) =>
        store.rules.filter((r) => matches(r, args.where)),
      ),
      deleteMany: vi.fn(async (args: { where: Where }) => {
        const before = store.rules.length;
        store.rules = store.rules.filter((r) => !matches(r, args.where));
        return { count: before - store.rules.length };
      }),
      create: vi.fn(
        async (args: { data: Record<string, unknown> & { id: string; userId: string } }) => {
          store.rules.push(args.data);
          return args.data;
        },
      ),
    },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma, db: prisma };
});
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: vi.fn(async () => {}),
  requireAppAccess: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../mail/list-unsubscribe.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/list-unsubscribe.js")>();
  return { ...original, executeOneClickUnsubscribe: m.oneClick };
});
vi.mock("../mail/providers/dispatch.js", () => ({
  mailActionsFor: m.mailActionsFor,
  mailActionsForProvider: vi.fn(),
  canSendFrom: m.canSend,
}));
vi.mock("../mail/mail-action-plan.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-action-plan.js")>();
  return { ...original, resolveSelector: m.resolve };
});
vi.mock("../mail/mail-actions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-actions.js")>();
  return { ...original, executeMailAction: m.execute };
});
vi.mock("../mail/unsubscribe-quota.js", () => ({ reserveAutoUnsubscribe: m.reserve }));
vi.mock("../judge/user-outcome.js", () => ({
  noteEmailOutcome: m.note,
  noteEmailOutcomes: vi.fn(),
}));
vi.mock("../mail/sent-messages.js", () => ({ recordSentMessage: vi.fn(async () => {}) }));
vi.mock("../mail/outlook-token.js", () => ({ resolveOutlookBearer: m.bearer }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const PREFIX = "/api/email/senders";
const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const auth = () => ({ authorization: `Bearer ${TOKEN}` });
const FLAGS = [
  "MAIL_CLEANUP_ENABLED",
  "LIST_UNSUBSCRIBE_ALL_PROVIDERS",
  "BULK_UNSUBSCRIBE_ENABLED",
];

let seq = 0;
function row(init: Partial<Row>): Row {
  seq += 1;
  return {
    id: `e${seq}`,
    userId: "user-1",
    gmailId: `g${seq}`,
    from: "Acme News <news@acme.example>",
    fromAddress: "news@acme.example",
    linkedInboxAccountId: null,
    receivedAt: new Date(Date.now() - seq * 60_000),
    listUnsubscribeMailto: null,
    listUnsubscribeUrl: "https://acme.example/u",
    listUnsubscribeOneClick: true,
    ...init,
  };
}

async function buildApp() {
  const { emailSenderRoutes } = await import("../routes/email-senders.js");
  const app = Fastify();
  await app.register(emailSenderRoutes, { prefix: PREFIX });
  await app.ready();
  return app;
}

const post = async (url: string, payload: unknown, headers = auth()) => {
  const app = await buildApp();
  const res = await app.inject({ method: "POST", url: `${PREFIX}${url}`, headers, payload });
  await app.close();
  return res;
};

beforeEach(() => {
  for (const flag of FLAGS) vi.stubEnv(flag, "true");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
  vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "");
  store.rows = [];
  store.plans = [];
  store.batches = [];
  store.receipts = [];
  store.blocks = [];
  store.rules = [];
  store.failBlockWrite = false;
  seq = 0;
  for (const fn of Object.values(m)) fn.mockReset();
  m.oneClick.mockResolvedValue({ ok: true });
  m.sendEmail.mockResolvedValue({ success: true, messageId: "sent-1" });
  m.mailActionsFor.mockImplementation(async () => ({ sendEmail: m.sendEmail }));
  m.resolve.mockImplementation(async (_user: string, selector: { from?: string }) => ({
    ok: true,
    ids: store.rows.filter((r) => r.fromAddress === selector.from).map((r) => r.id),
  }));
  m.execute.mockImplementation(async (input: { emailIds: string[] }) => ({
    batchId: "archive-batch",
    status: "DONE",
    requested: input.emailIds.length,
    succeeded: input.emailIds.length,
    failed: [],
  }));
  m.reserve.mockResolvedValue({ ok: true });
  m.canSend.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("dark while a flag is off", () => {
  it.each([
    ["MAIL_CLEANUP_ENABLED", "/unsubscribe"],
    ["LIST_UNSUBSCRIBE_ALL_PROVIDERS", "/unsubscribe"],
    ["LIST_UNSUBSCRIBE_ALL_PROVIDERS", "/unsubscribe/preview"],
    ["BULK_UNSUBSCRIBE_ENABLED", "/unsubscribe/bulk"],
  ])("%s off: POST %s answers exactly what an unregistered route answers", async (flag, url) => {
    vi.stubEnv(flag, "");
    store.rows = [row({})];
    const payload =
      url === "/unsubscribe/bulk"
        ? { senders: [{ sender: "news@acme.example", linkedInboxAccountId: null }] }
        : { emailId: "e1" };
    const bare = Fastify();
    await bare.ready();
    const unregistered = await bare.inject({ method: "POST", url: `${PREFIX}${url}`, payload });

    const authed = await post(url, payload);
    const anon = await post(url, payload, {} as ReturnType<typeof auth>);

    expect(authed.statusCode).toBe(404);
    expect(authed.body).toBe(unregistered.body);
    expect(anon.body).toBe(unregistered.body);
    expect(m.oneClick).not.toHaveBeenCalled();
    expect(store.batches).toEqual([]);
    await bare.close();
  });

  it("cohort: answers the default 404 to a user outside ROLLOUT_COHORT_USER_IDS", async () => {
    vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    store.rows = [row({})];
    expect((await post("/unsubscribe", { emailId: "e1" })).statusCode).toBe(404);
    expect(m.oneClick).not.toHaveBeenCalled();

    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-1");
    expect((await post("/unsubscribe", { emailId: "e1" })).statusCode).toBe(200);
  });
});

describe("POST /api/email/senders/unsubscribe", () => {
  it("unsubscribes one-click, then archives the sender's mail through a plan it makes and runs", async () => {
    store.rows = [row({}), row({ listUnsubscribeUrl: null, listUnsubscribeOneClick: false })];

    const res = await post("/unsubscribe", { emailId: "e1" });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.unsubscribe).toEqual({ method: "one-click", done: true });
    expect(m.oneClick).toHaveBeenCalledWith("https://acme.example/u");
    // The plan: the sender in the mail's own account, archive, pinned to the ids found.
    expect(m.resolve).toHaveBeenCalledWith(
      "user-1",
      { from: "news@acme.example", account: "primary" },
      "archive",
    );
    expect(store.plans).toHaveLength(1);
    expect(store.plans[0]).toMatchObject({
      userId: "user-1",
      action: "archive",
      source: "UI",
      emailIds: ["e1", "e2"],
      selector: { from: "news@acme.example", account: "primary" },
    });
    // Confirmed once (consumed), run over its pinned ids, and linked to the batch.
    expect(store.plans[0].consumedAt).toBeInstanceOf(Date);
    expect(store.plans[0].batchId).toBe("archive-batch");
    expect(m.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        action: "archive",
        emailIds: ["e1", "e2"],
        explicit: false,
        planId: store.plans[0].id,
      }),
    );
    expect(body.data.archive).toEqual({
      batchId: "archive-batch",
      status: "DONE",
      requested: 2,
      succeeded: 2,
      failed: 0,
    });
    // The unsubscribe before the archive.
    expect(m.oneClick.mock.invocationCallOrder[0]).toBeLessThan(
      m.execute.mock.invocationCallOrder[0],
    );
  });

  it("logs the unsubscribe as a settled, non-undoable ledger batch", async () => {
    store.rows = [row({})];

    const res = await post("/unsubscribe", { emailId: "e1", alsoArchive: false });

    const ledger = store.batches.find((b) => b.action === "unsubscribe");
    expect(res.json().data.ledgerBatchId).toBe(ledger?.id);
    expect(ledger).toMatchObject({
      userId: "user-1",
      source: "UI",
      status: "DONE",
      requested: 1,
      succeeded: 1,
      failed: 0,
    });
    // The undo window is closed from the start.
    expect((ledger?.undoExpiresAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
    expect(ledger?.items).toEqual([
      expect.objectContaining({
        userId: "user-1",
        emailId: "e1",
        providerMessageId: "g1",
        provider: "GOOGLE",
        status: "DONE",
      }),
    ]);
    expect(res.json().data.archive).toBeNull();
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.note).toHaveBeenCalledWith("user-1", "e1", "UNSUBSCRIBED");
  });

  it("the undo of that ledger batch is refused as NOT_UNDOABLE", async () => {
    store.rows = [row({})];
    const res = await post("/unsubscribe", { emailId: "e1", alsoArchive: false });
    const { undoMailBatch } = await import("../mail/mail-action-undo.js");

    const undo = await undoMailBatch("user-1", res.json().data.ledgerBatchId);

    expect(undo).toEqual({ kind: "refused", code: "NOT_UNDOABLE" });
  });

  it("archives by default (decision 5)", async () => {
    store.rows = [row({})];
    const res = await post("/unsubscribe", { emailId: "e1" });
    expect(res.json().data.archive.status).toBe("DONE");
    expect(m.execute).toHaveBeenCalledTimes(1);
  });

  it("a failed unsubscribe archives nothing and writes no ledger entry", async () => {
    // A mailto whose target is not one address, and no link to fall back to.
    store.rows = [
      row({
        listUnsubscribeUrl: null,
        listUnsubscribeOneClick: false,
        listUnsubscribeMailto: "mailto:x",
      }),
    ];

    const res = await post("/unsubscribe", { emailId: "e1" });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ success: false, code: "UNSUBSCRIBE_FAILED" });
    expect(m.execute).not.toHaveBeenCalled();
    expect(store.plans).toEqual([]);
    expect(store.batches).toEqual([]);
  });

  it("a handed-back link records no unsubscribe but still archives (the user's way out)", async () => {
    store.rows = [row({ listUnsubscribeOneClick: false })];

    const res = await post("/unsubscribe", { emailId: "e1" });

    expect(res.json().data.unsubscribe).toEqual({
      method: "link",
      done: false,
      url: "https://acme.example/u",
    });
    expect(res.json().data.ledgerBatchId).toBeNull();
    expect(store.batches.filter((b) => b.action === "unsubscribe")).toEqual([]);
    expect(res.json().data.archive.status).toBe("DONE");
  });

  it("acts on a sender in one account only (sender + linkedInboxAccountId)", async () => {
    store.rows = [
      row({ linkedInboxAccountId: "acct-imap", gmailId: "naver-imap:me@naver.example:1" }),
      row({}),
    ];

    const res = await post("/unsubscribe", {
      sender: " News@Acme.example ",
      linkedInboxAccountId: "acct-imap",
      alsoArchive: false,
    });

    expect(res.statusCode).toBe(200);
    expect(store.batches[0].items).toEqual([
      expect.objectContaining({
        emailId: "e1",
        provider: "NAVER",
        linkedInboxAccountId: "acct-imap",
      }),
    ]);
  });

  it("a mail of another user is not found, like a missing one", async () => {
    store.rows = [row({ userId: "user-2" })];

    const res = await post("/unsubscribe", { emailId: "e1" });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: "Not found.", code: "NOT_FOUND" });
    expect(m.oneClick).not.toHaveBeenCalled();
  });

  it("a mail with no List-Unsubscribe target is a 400", async () => {
    store.rows = [row({ listUnsubscribeUrl: null, listUnsubscribeOneClick: false })];
    const res = await post("/unsubscribe", { emailId: "e1" });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("NO_UNSUBSCRIBE_INFO");
  });

  it.each([
    [{}],
    [{ emailId: "e1", sender: "news@acme.example", linkedInboxAccountId: null }],
    [{ sender: "news@acme.example" }],
    [{ sender: "not an address", linkedInboxAccountId: null }],
  ])("refuses an ambiguous or invalid target %j", async (payload) => {
    const res = await post("/unsubscribe", payload);
    expect(res.statusCode).toBe(400);
    expect(m.oneClick).not.toHaveBeenCalled();
  });
});

describe("POST /api/email/senders/unsubscribe with alsoBlock", () => {
  beforeEach(() => {
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
    vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
  });

  it("unsubscribes, archives, then blocks the sender through the sender-blocks service (Spam, every account)", async () => {
    store.rows = [row({}), row({ listUnsubscribeUrl: null, listUnsubscribeOneClick: false })];

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.unsubscribe).toEqual({ method: "one-click", done: true });
    expect(data.archive.status).toBe("DONE");
    expect(data.block).toEqual({
      status: "BLOCKED",
      id: store.blocks[0].id,
      scope: "SENDER",
      value: "news@acme.example",
      mode: "SPAM",
    });
    // One block, no account (decision 2), Spam by default (decision 1), and its Silent pin.
    expect(store.blocks).toHaveLength(1);
    expect(store.blocks[0]).toMatchObject({
      userId: "user-1",
      scope: "SENDER",
      value: "news@acme.example",
      mode: "SPAM",
      source: "UI",
      pinRuleId: store.rules[0].id,
    });
    expect(store.blocks[0]).not.toHaveProperty("linkedInboxAccountId");
    expect(store.rules).toEqual([
      expect.objectContaining({
        userId: "user-1",
        name: "Block: news@acme.example",
        actionType: "PIN_TIER",
        actionValue: "SILENT",
      }),
    ]);
  });

  it("moves the existing mail once: the archive is the only mail action, the block runs after it", async () => {
    store.rows = [row({}), row({ listUnsubscribeUrl: null, listUnsubscribeOneClick: false })];
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.senderBlock.upsert).mockClear();

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.json().data.block.status).toBe("BLOCKED");
    expect(prisma.senderBlock.upsert).toHaveBeenCalledTimes(1);
    // The block's own apply-to-existing never ran: one plan, one action, archive.
    expect(m.execute).toHaveBeenCalledTimes(1);
    expect(m.execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: "archive", emailIds: ["e1", "e2"] }),
    );
    expect(m.resolve).toHaveBeenCalledTimes(1);
    expect(store.plans.map((plan) => plan.action)).toEqual(["archive"]);
    // Order: unsubscribe, archive, block.
    const blockWrite = vi.mocked(prisma.senderBlock.upsert).mock.invocationCallOrder[0];
    expect(m.oneClick.mock.invocationCallOrder[0]).toBeLessThan(
      m.execute.mock.invocationCallOrder[0],
    );
    expect(m.execute.mock.invocationCallOrder[0]).toBeLessThan(blockWrite);
  });

  it("with alsoArchive off, blocks and moves no existing mail at all", async () => {
    store.rows = [row({}), row({})];

    const res = await post("/unsubscribe", { emailId: "e1", alsoArchive: false, alsoBlock: true });

    expect(res.json().data).toMatchObject({ archive: null, block: { status: "BLOCKED" } });
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.resolve).not.toHaveBeenCalled();
    expect(store.plans).toEqual([]);
  });

  it("without alsoBlock the answer says block: null and nothing is blocked", async () => {
    store.rows = [row({})];
    const res = await post("/unsubscribe", { emailId: "e1" });
    expect(res.json().data.block).toBeNull();
    expect(store.blocks).toEqual([]);
    expect(store.rules).toEqual([]);
  });

  it.each([
    ["SENDER_BLOCK_ENABLED", ""],
    ["MAIL_SPAM_ACTIONS_ENABLED", ""],
    ["SENDER_BLOCK_ENABLED", "cohort"],
  ])("%s=%j: refused with 400 BLOCK_UNAVAILABLE before anything is sent", async (flag, value) => {
    vi.stubEnv(flag, value);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    store.rows = [row({})];

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ success: false, code: "BLOCK_UNAVAILABLE" });
    expect(m.oneClick).not.toHaveBeenCalled();
    expect(m.execute).not.toHaveBeenCalled();
    expect(store.batches).toEqual([]);
    expect(store.blocks).toEqual([]);
  });

  it("a public mailbox domain is refused as a whole (400 PUBLIC_DOMAIN) before anything is sent", async () => {
    store.rows = [row({ from: "Pal <pal@gmail.com>", fromAddress: "pal@gmail.com" })];

    const res = await post("/unsubscribe", {
      emailId: "e1",
      alsoBlock: true,
      blockScope: "DOMAIN",
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ success: false, code: "PUBLIC_DOMAIN" });
    expect(m.oneClick).not.toHaveBeenCalled();
    expect(store.batches).toEqual([]);
    expect(store.blocks).toEqual([]);
    expect(store.rules).toEqual([]);
  });

  it("blocks a whole domain when asked (blockScope DOMAIN)", async () => {
    store.rows = [row({})];
    const res = await post("/unsubscribe", {
      emailId: "e1",
      alsoBlock: true,
      blockScope: "DOMAIN",
    });
    expect(res.json().data.block).toMatchObject({
      status: "BLOCKED",
      scope: "DOMAIN",
      value: "acme.example",
    });
  });

  it("the user's own address is refused (400 OWN_ADDRESS) before anything is sent", async () => {
    store.rows = [row({ from: "Me <me@gmail.example>", fromAddress: "me@gmail.example" })];
    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("OWN_ADDRESS");
    expect(m.oneClick).not.toHaveBeenCalled();
  });

  it("at the 500-block cap: 409 TOO_MANY_BLOCKS before anything is sent", async () => {
    store.rows = [row({})];
    store.blocks = Array.from({ length: 500 }, (_, i) => ({
      id: `old-${i}`,
      userId: "user-1",
      scope: "SENDER",
      value: `s${i}@x.example`,
    }));

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("TOO_MANY_BLOCKS");
    expect(m.oneClick).not.toHaveBeenCalled();
    expect(store.blocks).toHaveLength(500);
  });

  it("a mail of another user is not found (404), like a missing one", async () => {
    store.rows = [row({ userId: "user-2" })];
    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: "Not found.", code: "NOT_FOUND" });
    expect(store.blocks).toEqual([]);
  });

  it("blockScope without alsoBlock is a 400", async () => {
    store.rows = [row({})];
    const res = await post("/unsubscribe", { emailId: "e1", blockScope: "SENDER" });
    expect(res.statusCode).toBe(400);
    expect(m.oneClick).not.toHaveBeenCalled();
  });

  it("a failed unsubscribe blocks nothing", async () => {
    // A mailto whose target is not one address, and no link to fall back to.
    store.rows = [
      row({
        listUnsubscribeUrl: null,
        listUnsubscribeOneClick: false,
        listUnsubscribeMailto: "mailto:x",
      }),
    ];

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(502);
    expect(store.blocks).toEqual([]);
    expect(store.rules).toEqual([]);
  });

  it("a handed-back link still blocks, like the archive (the user asked for both)", async () => {
    store.rows = [row({ listUnsubscribeOneClick: false })];

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.json().data.unsubscribe).toMatchObject({ method: "link", done: false });
    expect(res.json().data.block).toMatchObject({ status: "BLOCKED", value: "news@acme.example" });
    expect(store.blocks).toHaveLength(1);
  });

  it("a sender already blocked keeps its block as it is (mode, pin), counted once at the cap", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.senderBlock.upsert).mockClear();
    store.rows = [row({})];
    store.blocks = Array.from({ length: 500 }, (_, i) => ({
      id: `old-${i}`,
      userId: "user-1",
      scope: "SENDER",
      value: i === 0 ? "news@acme.example" : `s${i}@x.example`,
      mode: i === 0 ? "TRASH" : "SPAM",
      source: "UI",
      appliedCount: 3,
      lastAppliedAt: null,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    }));

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.block).toEqual({
      status: "BLOCKED",
      id: "old-0",
      scope: "SENDER",
      value: "news@acme.example",
      mode: "TRASH",
    });
    expect(prisma.senderBlock.upsert).not.toHaveBeenCalled();
    expect(store.rules).toEqual([]);
    expect(store.blocks).toHaveLength(500);
  });

  it("the cap reached between the check and the write is TOO_MANY_BLOCKS inside a success answer", async () => {
    const { prisma } = await import("../db.js");
    store.rows = [row({})];
    // The early check sees room; another confirm fills the last slot before the write.
    vi.mocked(prisma.senderBlock.count).mockResolvedValueOnce(499).mockResolvedValueOnce(500);

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.unsubscribe.done).toBe(true);
    expect(res.json().data.block).toEqual({ status: "FAILED", code: "TOO_MANY_BLOCKS" });
    expect(store.blocks).toEqual([]);
    expect(store.rules).toEqual([]);
  });

  it("a block write that throws after the unsubscribe is BLOCK_FAILED inside a success answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.rows = [row({})];
    store.failBlockWrite = true;

    const res = await post("/unsubscribe", { emailId: "e1", alsoBlock: true });

    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.unsubscribe.done).toBe(true);
    expect(data.ledgerBatchId).toBeTruthy();
    expect(data.block).toEqual({ status: "FAILED", code: "BLOCK_FAILED" });
    // The database's own words never reach the client.
    expect(res.body).not.toMatch(/connection reset/);
  });
});

describe("mailto from an IMAP account", () => {
  const imapMailto = () =>
    row({
      linkedInboxAccountId: "acct-imap",
      gmailId: "naver-imap:me@naver.example:9",
      listUnsubscribeUrl: null,
      listUnsubscribeOneClick: false,
      listUnsubscribeMailto: "mailto:leave@acme.example?subject=stop",
    });

  it("is sent over the account's own send (SMTP) with a receipt minted first", async () => {
    vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "true");
    store.rows = [imapMailto()];

    const res = await post("/unsubscribe", {
      emailId: "e1",
      alsoArchive: false,
      confirmedRecipient: "leave@acme.example",
    });

    expect(res.json().data.unsubscribe).toEqual({ method: "mailto", done: true });
    expect(m.mailActionsFor).toHaveBeenCalledWith("user-1", "acct-imap");
    expect(store.receipts).toEqual([
      expect.objectContaining({
        userId: "user-1",
        route: "unsubscribe",
        action: "send_email",
        inbox: "acct-imap",
        emailId: "e1",
        status: "PENDING",
      }),
    ]);
    expect(m.sendEmail).toHaveBeenCalledWith(
      "user-1",
      "leave@acme.example",
      "stop",
      "unsubscribe",
      [],
      { linkedInboxAccountId: "acct-imap" },
    );
  });

  it("an account that cannot send (generic IMAP) gets the link, or a clear failure without one", async () => {
    m.mailActionsFor.mockImplementation(async () => ({
      sendEmail: vi.fn(async () => ({ unsupported: true })),
    }));
    store.rows = [imapMailto()];

    const res = await post("/unsubscribe", {
      emailId: "e1",
      confirmedRecipient: "leave@acme.example",
    });

    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe("UNSUBSCRIBE_FAILED");
    expect(m.execute).not.toHaveBeenCalled();
  });
});

describe("the mailto goes only to the recipient the user confirmed", () => {
  const mailtoOnly = () =>
    row({
      listUnsubscribeUrl: null,
      listUnsubscribeOneClick: false,
      listUnsubscribeMailto: "mailto:leave@acme.example",
    });

  it.each([
    ["no confirmed recipient", {}],
    ["another recipient", { confirmedRecipient: "someone@else.example" }],
  ])("%s: nothing is sent (409 RECIPIENT_CHANGED)", async (_label, extra) => {
    store.rows = [mailtoOnly()];

    const res = await post("/unsubscribe", { emailId: "e1", ...extra });

    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("RECIPIENT_CHANGED");
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.execute).not.toHaveBeenCalled();
  });

  it("a failed one-click never falls back to an unconfirmed mailto: the link comes back", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    store.rows = [row({ listUnsubscribeMailto: "mailto:leave@acme.example" })];
    m.oneClick.mockResolvedValue({ ok: false, reason: "http-500" });

    const res = await post("/unsubscribe", { emailId: "e1", alsoArchive: false });

    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(res.json().data.unsubscribe).toMatchObject({ method: "link", done: false });
  });

  it("the confirmed recipient is compared normalized", async () => {
    store.rows = [mailtoOnly()];
    const res = await post("/unsubscribe", {
      emailId: "e1",
      alsoArchive: false,
      confirmedRecipient: " Leave@Acme.example ",
    });
    expect(res.json().data.unsubscribe).toEqual({ method: "mailto", done: true });
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
  });
});

describe("failures after the unsubscribe never hide it", () => {
  it("an archive that throws is ARCHIVE_FAILED inside a success answer that keeps the ledger id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.rows = [row({})];
    m.execute.mockRejectedValue(new Error("pooler dropped"));

    const res = await post("/unsubscribe", { emailId: "e1" });

    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.unsubscribe).toEqual({ method: "one-click", done: true });
    expect(data.ledgerBatchId).toBe(store.batches.find((b) => b.action === "unsubscribe")?.id);
    expect(data.archive).toMatchObject({ status: "SKIPPED", code: "ARCHIVE_FAILED" });
  });

  it("bulk: one sender that throws fails alone; the others run and are recorded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.rows = [
      row({}),
      row({
        from: "D <d@d.example>",
        fromAddress: "d@d.example",
        listUnsubscribeUrl: "https://d.example/u",
      }),
    ];
    m.reserve.mockImplementation(async (_user: string, url: string) => {
      if (url.includes("d.example")) throw new Error("boom");
      return { ok: true };
    });
    // reserveSlot catches its own errors; make the target lookup throw instead.
    const { prisma } = await import("../db.js");
    const findFirst = prisma.emailMessage.findFirst as unknown as ReturnType<typeof vi.fn>;
    const original = findFirst.getMockImplementation();
    findFirst.mockImplementation(async (args: { where: Where }) => {
      if (args.where.fromAddress === "d@d.example") throw new Error("db down");
      return original?.(args);
    });

    const res = await post("/unsubscribe/bulk", {
      senders: [
        { sender: "news@acme.example", linkedInboxAccountId: null },
        { sender: "d@d.example", linkedInboxAccountId: null },
      ],
    });
    findFirst.mockImplementation(original as never);

    expect(res.statusCode).toBe(200);
    expect(res.json().data.items).toEqual([
      { sender: "news@acme.example", linkedInboxAccountId: null, status: "done" },
      { sender: "d@d.example", linkedInboxAccountId: null, status: "failed", code: "INTERNAL" },
    ]);
    const ledger = store.batches.find((b) => b.action === "unsubscribe");
    expect(ledger).toMatchObject({ requested: 1, succeeded: 1 });
  });

  it("bulk: an archive that throws is ARCHIVE_FAILED, the items still come back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.rows = [row({})];
    m.execute.mockRejectedValue(new Error("pooler dropped"));

    const res = await post("/unsubscribe/bulk", {
      senders: [{ sender: "news@acme.example", linkedInboxAccountId: null }],
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.items[0].status).toBe("done");
    expect(res.json().data.archive).toMatchObject({ status: "SKIPPED", code: "ARCHIVE_FAILED" });
  });
});

describe("an Outlook sender whose headers were never read", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads them once (Graph $select=internetMessageHeaders) when the unsubscribe is asked for", async () => {
    const { resetOutlookListUnsubscribeCacheForTests } = await import(
      "../mail/outlook-list-unsubscribe.js"
    );
    resetOutlookListUnsubscribeCacheForTests();
    m.bearer.mockResolvedValue({ accessToken: "tok", email: "me@outlook.example" });
    const graph = vi.fn(async () =>
      Response.json({
        internetMessageHeaders: [
          { name: "List-Unsubscribe", value: "<https://acme.example/ol>" },
          { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
        ],
      }),
    );
    vi.stubGlobal("fetch", graph);
    store.rows = [
      row({
        linkedInboxAccountId: "acct-ol",
        gmailId: "outlook:me@outlook.example:AAMk1",
        listUnsubscribeUrl: null,
        listUnsubscribeOneClick: false,
      }),
    ];

    const res = await post("/unsubscribe", {
      sender: "news@acme.example",
      linkedInboxAccountId: "acct-ol",
      alsoArchive: false,
    });

    expect(res.json().data.unsubscribe).toEqual({ method: "one-click", done: true });
    expect(graph).toHaveBeenCalledTimes(1);
    expect(String((graph.mock.calls[0] as unknown[])[0])).toContain(
      "/me/messages/AAMk1?$select=internetMessageHeaders",
    );
    expect(m.oneClick).toHaveBeenCalledWith("https://acme.example/ol");
  });
});

describe("POST /api/email/senders/unsubscribe/preview", () => {
  it("names the method, the mailto recipient and the account, and sends nothing", async () => {
    store.rows = [
      row({
        linkedInboxAccountId: "acct-imap",
        listUnsubscribeMailto: "mailto:leave@acme.example",
        listUnsubscribeOneClick: false,
        listUnsubscribeUrl: null,
      }),
    ];

    const res = await post("/unsubscribe/preview", { emailId: "e1" });

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      emailId: "e1",
      sender: "news@acme.example",
      displayName: "Acme News",
      linkedInboxAccountId: "acct-imap",
      accountLabel: "me@naver.example",
      method: "mailto",
      mailtoRecipient: "leave@acme.example",
      linkHost: null,
      archivable: 1,
      archiveTooMany: false,
    });
    expect(m.oneClick).not.toHaveBeenCalled();
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(store.plans).toEqual([]);
  });

  it("never promises a mailto the account cannot send: link instead, or CANNOT_SEND", async () => {
    m.canSend.mockResolvedValue(false);
    store.rows = [
      row({
        linkedInboxAccountId: "acct-imap",
        listUnsubscribeMailto: "mailto:leave@acme.example",
        listUnsubscribeOneClick: false,
      }),
    ];
    const withLink = await post("/unsubscribe/preview", { emailId: "e1" });
    expect(withLink.json().data).toMatchObject({ method: "link", mailtoRecipient: null });

    store.rows = [
      row({
        linkedInboxAccountId: "acct-imap",
        listUnsubscribeMailto: "mailto:leave@acme.example",
        listUnsubscribeOneClick: false,
        listUnsubscribeUrl: null,
      }),
    ];
    const mailtoOnly = await post("/unsubscribe/preview", { emailId: "e2" });
    expect(mailtoOnly.statusCode).toBe(400);
    expect(mailtoOnly.json().code).toBe("CANNOT_SEND");
    expect(m.canSend).toHaveBeenCalledWith("user-1", "acct-imap");
  });

  it("says when more mail matches than one clean-up takes", async () => {
    store.rows = [row({})];
    m.resolve.mockResolvedValue({ ok: false, refused: "TOO_MANY", matched: 1001 });
    const res = await post("/unsubscribe/preview", { emailId: "e1" });
    expect(res.json().data).toMatchObject({ method: "one-click", archiveTooMany: true });
  });
});

describe("POST /api/email/senders/unsubscribe/bulk", () => {
  const senders = (...list: Array<[string, string | null]>) =>
    list.map(([sender, linkedInboxAccountId]) => ({ sender, linkedInboxAccountId }));

  it("one-click only: a mailto or link sender is skipped as NEEDS_CONFIRMATION, never sent", async () => {
    store.rows = [
      row({}),
      row({
        from: "B <b@lists.example>",
        fromAddress: "b@lists.example",
        listUnsubscribeOneClick: false,
        listUnsubscribeUrl: null,
        listUnsubscribeMailto: "mailto:leave@lists.example",
      }),
    ];

    const res = await post("/unsubscribe/bulk", {
      senders: senders(["news@acme.example", null], ["b@lists.example", null]),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.items).toEqual([
      { sender: "news@acme.example", linkedInboxAccountId: null, status: "done" },
      {
        sender: "b@lists.example",
        linkedInboxAccountId: null,
        status: "skipped",
        code: "NEEDS_CONFIRMATION",
      },
    ]);
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.oneClick).toHaveBeenCalledTimes(1);
  });

  it("takes a slot of the existing caps before each POST; a refused cap sends nothing", async () => {
    store.rows = [
      row({}),
      row({
        from: "C <c@c.example>",
        fromAddress: "c@c.example",
        listUnsubscribeUrl: "https://c.example/u",
      }),
    ];
    m.reserve.mockImplementation(async (_user: string, url: string) =>
      url.includes("c.example") ? { ok: false, reason: "host-cap" } : { ok: true },
    );

    const res = await post("/unsubscribe/bulk", {
      senders: senders(["news@acme.example", null], ["c@c.example", null]),
    });

    expect(m.reserve).toHaveBeenCalledWith("user-1", "https://acme.example/u");
    expect(m.reserve).toHaveBeenCalledWith("user-1", "https://c.example/u");
    expect(m.oneClick).toHaveBeenCalledTimes(1);
    expect(m.oneClick).toHaveBeenCalledWith("https://acme.example/u");
    expect(res.json().data.items[1]).toMatchObject({ status: "skipped", code: "host-cap" });
  });

  it("a cap check that fails refuses (fewer POSTs, never more)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.rows = [row({})];
    m.reserve.mockRejectedValue(new Error("db down"));
    const res = await post("/unsubscribe/bulk", { senders: senders(["news@acme.example", null]) });
    expect(res.json().data.items[0]).toMatchObject({
      status: "skipped",
      code: "quota-unavailable",
    });
    expect(m.oneClick).not.toHaveBeenCalled();
  });

  it("one ledger batch for the POSTs made, one plan archiving every unsubscribed sender", async () => {
    store.rows = [
      row({}),
      row({
        from: "D <d@d.example>",
        fromAddress: "d@d.example",
        listUnsubscribeUrl: "https://d.example/u",
      }),
      row({
        from: "F <f@f.example>",
        fromAddress: "f@f.example",
        listUnsubscribeUrl: "https://f.example/u",
      }),
    ];
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    m.oneClick.mockImplementation(async (url: string) =>
      url.includes("f.example") ? { ok: false, reason: "http-410" } : { ok: true },
    );

    const res = await post("/unsubscribe/bulk", {
      senders: senders(["news@acme.example", null], ["d@d.example", null], ["f@f.example", null]),
    });

    const data = res.json().data;
    expect(data.items.map((i: { status: string }) => i.status)).toEqual(["done", "done", "failed"]);
    expect(data.items[2].code).toBe("http-410");
    const ledgers = store.batches.filter((b) => b.action === "unsubscribe");
    expect(ledgers).toHaveLength(1);
    expect(ledgers[0]).toMatchObject({ status: "PARTIAL", requested: 3, succeeded: 2, failed: 1 });
    expect(ledgers[0].items).toEqual([
      expect.objectContaining({ emailId: "e1", status: "DONE" }),
      expect.objectContaining({ emailId: "e2", status: "DONE" }),
      expect.objectContaining({ emailId: "e3", status: "FAILED", failureCode: "http-410" }),
    ]);
    // One plan over the union of the unsubscribed senders (the failed one is left alone).
    expect(store.plans).toHaveLength(1);
    expect(store.plans[0]).toMatchObject({
      emailIds: ["e1", "e2"],
      selector: {
        senders: [
          { from: "news@acme.example", account: "primary" },
          { from: "d@d.example", account: "primary" },
        ],
      },
    });
    expect(data.archive).toMatchObject({ status: "DONE", requested: 2 });
  });

  it("refuses more than 20 senders per confirmation (decision 11)", async () => {
    const many = Array.from({ length: 21 }, (_, i) => [`s${i}@x.example`, null] as [string, null]);
    const res = await post("/unsubscribe/bulk", { senders: senders(...many) });
    expect(res.statusCode).toBe(400);
    expect(m.oneClick).not.toHaveBeenCalled();
  });

  it("a sender of another user is not found and nothing is sent for it", async () => {
    store.rows = [row({ userId: "user-2" })];
    const res = await post("/unsubscribe/bulk", { senders: senders(["news@acme.example", null]) });
    expect(res.json().data.items[0]).toMatchObject({ status: "skipped", code: "NOT_FOUND" });
    expect(m.oneClick).not.toHaveBeenCalled();
    expect(res.json().data.archive).toMatchObject({ status: "SKIPPED", code: "NOT_UNSUBSCRIBED" });
  });
});
