/**
 * A restart loses the worker, not the committed ledger or the mailbox. Simulate
 * the transaction failing immediately after a successful provider move, then
 * import a fresh drain and let the background sweep reconcile the stored work.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderStep, RunOutcome, RunTarget } from "../mail/mail-action-runners.js";

const m = vi.hoisted(() => ({
  runProviderStep: vi.fn(),
  resolveOutlookBearer: vi.fn(),
  readGmailLabels: vi.fn(),
  findImapMove: vi.fn(),
  resolveAttention: vi.fn(async () => {}),
  capture: vi.fn(),
}));

vi.mock("../mail/mail-action-runners.js", () => ({ runProviderStep: m.runProviderStep }));
vi.mock("../mail/gmail-label-actions.js", () => ({ readGmailLabels: m.readGmailLabels }));
vi.mock("../mail/outlook-token.js", () => ({
  resolveOutlookBearer: m.resolveOutlookBearer,
}));
vi.mock("../mail/gmail.js", () => ({ markLinkedInboxForReconnect: vi.fn() }));
vi.mock("../mail/providers/imap-moved.js", () => ({ findMove: m.findImapMove }));
vi.mock("../judge/attention-resolve.js", () => ({
  resolveAttentionForEmails: m.resolveAttention,
}));
vi.mock("../judge/user-outcome.js", () => ({ noteEmailOutcomes: vi.fn() }));
vi.mock("../report-db-failure.js", () => ({
  logDbFailure: vi.fn(),
  captureDbFailure: m.capture,
}));
vi.mock("../db.js", () => ({ prisma, db: prisma, INTERACTIVE_TX_OPTIONS: {} }));

const USER = "user-1";
const BATCH = "batch-1";
const MAILBOX = "ops@example.test";

type ItemStatus = "PENDING" | "IN_FLIGHT" | "DONE" | "FAILED";

interface Item extends RunTarget {
  userId: string;
  batchId: string;
  priorTier: string | null;
  status: ItemStatus;
  failureCode: string | null;
  updatedAt: Date;
}

interface Batch {
  id: string;
  userId: string;
  action: "archive";
  status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED";
  createdAt: Date;
  updatedAt: Date;
  claimedAt: Date | null;
  claimToken: string | null;
  succeeded: number;
  failed: number;
}

function item(emailId: string): Item {
  return {
    emailId,
    userId: USER,
    batchId: BATCH,
    provider: "OUTLOOK",
    providerMessageId: `outlook:${MAILBOX}:immutable-${emailId}`,
    linkedInboxAccountId: "outlook-1",
    priorTier: "QUEUE",
    status: "PENDING",
    failureCode: null,
    updatedAt: new Date(),
  };
}

function newState() {
  const now = new Date();
  const batch: Batch = {
    id: BATCH,
    userId: USER,
    action: "archive",
    status: "RUNNING",
    createdAt: now,
    updatedAt: now,
    claimedAt: null,
    claimToken: null,
    succeeded: 0,
    failed: 0,
  };
  return { batch, items: [item("e1")], inbox: new Set(["e1"]) };
}

let state: ReturnType<typeof newState>;
let loseOutcomeWrite: boolean;
const archive = new Set<string>();
const graphFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

type Scalar = string | Date | null;
type Filter = Scalar | { in?: Scalar[]; lt?: Date; lte?: Date; not?: Scalar };
interface Where {
  [field: string]: Filter | Where[] | undefined;
  OR?: Where[];
  AND?: Where[];
}

const key = (value: unknown) => (value instanceof Date ? value.valueOf() : value);

function matchesFilter(actual: unknown, condition: Filter): boolean {
  if (condition === null || typeof condition === "string" || condition instanceof Date) {
    return key(actual) === key(condition);
  }
  if (condition.in) return condition.in.some((value) => key(value) === key(actual));
  if ("not" in condition) return key(actual) !== key(condition.not);
  return (
    actual instanceof Date &&
    (condition.lt ? actual < condition.lt : !!condition.lte && actual <= condition.lte)
  );
}

function matches<T extends object>(row: T, where: Where): boolean {
  return Object.entries(where).every(([field, condition]) => {
    if (condition === undefined) return true;
    if (Array.isArray(condition)) {
      return field === "OR"
        ? condition.some((part) => matches(row, part))
        : condition.every((part) => matches(row, part));
    }
    return matchesFilter(row[field as keyof T], condition);
  });
}

interface ReadQuery {
  where: Where;
  take?: number;
}

const prisma = {
  mailActionBatch: {
    findMany: vi.fn(async ({ where }: ReadQuery) =>
      matches(state.batch, where) ? [{ ...state.batch }] : [],
    ),
    findFirst: vi.fn(async ({ where }: ReadQuery) =>
      matches(state.batch, where) ? { ...state.batch } : null,
    ),
    updateMany: vi.fn(({ where, data }: { where: Where; data: Partial<Batch> }) => {
      if (!matches(state.batch, where)) return Promise.resolve({ count: 0 });
      state.batch = { ...state.batch, updatedAt: new Date(), ...data };
      return Promise.resolve({ count: 1 });
    }),
  },
  mailActionItem: {
    findMany: vi.fn(async ({ where, take }: ReadQuery) =>
      state.items
        .filter((row) => matches(row, where))
        .slice(0, take)
        .map((row) => ({ ...row })),
    ),
    updateMany: vi.fn(({ where, data }: { where: Where; data: Partial<Item> }) => {
      if (loseOutcomeWrite && data.status === "DONE") {
        loseOutcomeWrite = false;
        return Promise.reject(
          new Error("database connection lost before the outcome was recorded"),
        );
      }
      let count = 0;
      state.items = state.items.map((row) => {
        if (!matches(row, where)) return row;
        count++;
        return { ...row, ...data };
      });
      return Promise.resolve({ count });
    }),
    groupBy: vi.fn(async ({ where }: ReadQuery) =>
      Array.from(
        Map.groupBy(
          state.items.filter((row) => matches(row, where)),
          (row) => row.status,
        ),
        ([status, rows]) => ({ status, _count: { _all: rows.length } }),
      ),
    ),
  },
  emailMessage: {
    deleteMany: vi.fn(({ where }: ReadQuery) => {
      const deleted = [...state.inbox].filter((id) => matches({ userId: USER, id }, where));
      for (const id of deleted) state.inbox.delete(id);
      return Promise.resolve({ count: deleted.length });
    }),
  },
  async $transaction<T>(work: (tx: typeof prisma) => Promise<T>): Promise<T> {
    const before = structuredClone(state);
    try {
      return await work(prisma);
    } catch (err) {
      state = before;
      throw err;
    }
  },
};

function agedClaim(claimToken = state.batch.claimToken) {
  const stale = new Date(Date.now() - 20 * 60_000);
  state.batch = { ...state.batch, claimedAt: stale, updatedAt: stale, claimToken };
}

function freshDrain() {
  vi.resetModules();
  return import("../mail/mail-action-drain.js");
}

beforeEach(() => {
  vi.clearAllMocks();
  archive.clear();
  state = newState();
  loseOutcomeWrite = false;
  m.resolveOutlookBearer.mockResolvedValue({ accessToken: "test-bearer", email: MAILBOX });
  graphFetch.mockImplementation(graphRequest);
  vi.stubGlobal("fetch", graphFetch);
  m.runProviderStep.mockImplementation(runOutlook);
  m.readGmailLabels.mockResolvedValue(null);
  m.findImapMove.mockResolvedValue(null);
});

afterEach(() => vi.unstubAllGlobals());

function graphRequest(url: string, init: RequestInit): Promise<Response> {
  const { pathname } = new URL(url);
  if (pathname === "/v1.0/me/mailFolders/archive" && init.method === "GET") {
    return Promise.resolve(Response.json({ id: "archive-id" }));
  }
  const match = /^\/v1\.0\/me\/messages\/([^/]+)(\/move)?$/.exec(pathname);
  if (!match) return Promise.reject(new Error(`Unexpected Graph path ${pathname}`));
  const id = `outlook:${MAILBOX}:${decodeURIComponent(match[1])}`;
  if (init.method === "POST" && match[2]) {
    expect(JSON.parse(String(init.body))).toEqual({ destinationId: "archive" });
    expect(archive.has(id)).toBe(false);
    archive.add(id);
    return Promise.resolve(Response.json({}, { status: 201 }));
  }
  expect(init.method).toBe("GET");
  return Promise.resolve(
    Response.json({ parentFolderId: archive.has(id) ? "archive-id" : "inbox-id" }),
  );
}

async function runOutlook(userId: string, step: ProviderStep, targets: readonly RunTarget[]) {
  const { outlookMailActions } = await import("../mail/providers/outlook.js");
  const outcomes = new Map<string, RunOutcome>();
  for (const { emailId, linkedInboxAccountId, providerMessageId } of targets) {
    const result = await outlookMailActions[step](userId, providerMessageId, linkedInboxAccountId);
    outcomes.set(
      emailId,
      "success" in result ? { ok: true } : { ok: false, code: "NOT_CONNECTED" },
    );
  }
  return outcomes;
}

describe("mail action restart recovery", () => {
  it("records a move after restart without issuing a second provider mutation or needing a list request", async () => {
    const worker = await freshDrain();
    loseOutcomeWrite = true;
    await worker.drainBatch(USER, BATCH);

    expect(archive.has(item("e1").providerMessageId)).toBe(true);
    expect(state.items[0].status).toBe("IN_FLIGHT");
    expect(state.inbox.has("e1")).toBe(true);
    expect(state.batch.status).toBe("RUNNING");
    expect(m.capture).toHaveBeenCalled();

    agedClaim();
    const restarted = await freshDrain();
    await restarted.recoverStaleMailActions();

    expect(m.runProviderStep).toHaveBeenCalledTimes(1);
    expect(m.resolveOutlookBearer.mock.calls).toEqual([
      [USER, "outlook-1"],
      [USER, "outlook-1"],
    ]);
    expect(graphFetch.mock.calls.map(([url, request]) => [url, request.method])).toEqual([
      ["https://graph.microsoft.com/v1.0/me/messages/immutable-e1/move", "POST"],
      ["https://graph.microsoft.com/v1.0/me/messages/immutable-e1?$select=parentFolderId", "GET"],
      ["https://graph.microsoft.com/v1.0/me/mailFolders/archive?$select=id", "GET"],
    ]);
    for (const [, request] of graphFetch.mock.calls) {
      expect(new Headers(request.headers).get("Prefer")).toBe('IdType="ImmutableId"');
    }
    expect(state.items[0]).toMatchObject({ status: "DONE", failureCode: null });
    expect(state.batch).toMatchObject({ status: "DONE", succeeded: 1, failed: 0 });
    expect(state.inbox.has("e1")).toBe(false);
  });

  it("fails an unproven attempt without replaying it and still runs items the worker never attempted", async () => {
    state.items = [{ ...item("e1"), status: "IN_FLIGHT" }, item("e2")];
    state.inbox.add("e2");
    agedClaim("previous-worker");

    const restarted = await freshDrain();
    await restarted.recoverStaleMailActions();

    expect(m.runProviderStep).toHaveBeenCalledExactlyOnceWith(USER, "archive", [
      expect.objectContaining({ emailId: "e2" }),
    ]);
    expect(state.items).toMatchObject([
      { emailId: "e1", status: "FAILED", failureCode: "RECOVERY_UNCERTAIN" },
      { emailId: "e2", status: "DONE" },
    ]);
    expect(state.batch).toMatchObject({ status: "PARTIAL", succeeded: 1, failed: 1 });
    expect(state.inbox).toEqual(new Set(["e1"]));
  });

  it("does not let a worker settle an outcome after a new worker takes its stale claim", async () => {
    let releaseWorker = () => {};
    const response = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    m.runProviderStep.mockImplementationOnce(async () => {
      archive.add(item("e1").providerMessageId);
      await response;
      return new Map<string, RunOutcome>([["e1", { ok: true }]]);
    });
    const original = (await freshDrain()).drainBatch(USER, BATCH);

    try {
      await vi.waitFor(() => expect(archive.has(item("e1").providerMessageId)).toBe(true));
      agedClaim();
      const restarted = await freshDrain();
      await restarted.recoverStaleMailActions();
      expect(state.items[0].status).toBe("DONE");
    } finally {
      releaseWorker();
      await original;
    }

    expect(m.runProviderStep).toHaveBeenCalledTimes(1);
    expect(prisma.emailMessage.deleteMany).toHaveBeenCalledTimes(1);
    expect(state.batch).toMatchObject({ status: "DONE", succeeded: 1, failed: 0 });
  });

  it("reconciles a claimed batch from the old worker instead of replaying its pending messages", async () => {
    archive.add(item("e1").providerMessageId);
    agedClaim();

    const restarted = await freshDrain();
    await restarted.recoverStaleMailActions();

    expect(m.runProviderStep).not.toHaveBeenCalled();
    expect(state.items[0].status).toBe("DONE");
    expect(state.batch).toMatchObject({ status: "DONE", succeeded: 1, failed: 0 });
  });
});

describe("provider evidence across a restart", () => {
  it("accepts an archived Gmail message but does not treat a trashed message as archived", async () => {
    m.readGmailLabels.mockResolvedValueOnce(["IMPORTANT"]).mockResolvedValueOnce(["TRASH"]);
    const { reconcileAction } = await import("../mail/mail-action-reconcile.js");

    const outcomes = await reconcileAction(USER, "archive", [
      { ...item("e1"), provider: "GOOGLE", providerMessageId: "gm-1", linkedInboxAccountId: null },
      {
        ...item("e2"),
        provider: "GOOGLE",
        providerMessageId: "gm-2",
        linkedInboxAccountId: "gm-2",
      },
    ]);

    expect(outcomes.get("e1")).toEqual({ ok: true });
    expect(outcomes.get("e2")).toEqual({ ok: false, code: "RECOVERY_UNCERTAIN" });
    expect(m.readGmailLabels.mock.calls).toEqual([
      [USER, "gm-1", null],
      [USER, "gm-2", "gm-2"],
    ]);
    expect(m.runProviderStep).not.toHaveBeenCalled();
  });

  it("uses only an IMAP move receipt scoped to the mailbox, folder role and start of the attempt", async () => {
    m.findImapMove.mockResolvedValueOnce({ folderUid: 42 });
    const { reconcileAction } = await import("../mail/mail-action-reconcile.js");
    const e1 = {
      ...item("e1"),
      provider: "NAVER" as const,
      providerMessageId: "naver:ops@example.test:7",
      linkedInboxAccountId: "naver-1",
    };
    const e2 = { ...e1, emailId: "e2", providerMessageId: "naver:ops@example.test:8" };

    const outcomes = await reconcileAction(USER, "archive", [e1, e2]);

    expect(outcomes.get("e1")).toEqual({ ok: true });
    expect(outcomes.get("e2")).toEqual({ ok: false, code: "RECOVERY_UNCERTAIN" });
    expect(m.findImapMove.mock.calls).toEqual([
      [
        { userId: USER, linkedInboxAccountId: "naver-1" },
        e1.providerMessageId,
        "ARCHIVE",
        e1.updatedAt,
      ],
      [
        { userId: USER, linkedInboxAccountId: "naver-1" },
        e2.providerMessageId,
        "ARCHIVE",
        e2.updatedAt,
      ],
    ]);
    expect(m.runProviderStep).not.toHaveBeenCalled();
  });
});
