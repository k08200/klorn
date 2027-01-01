/**
 * An approved mail leaves at most once.
 *
 * Gmail can accept a send and the answer still be lost (a reset, a timeout, a
 * 502 from an edge). The outbox used to read that as "transient" and send the
 * mail again, up to five times. These tests run the real outbox, tool executor
 * and Gmail sender; only the database and the Google client are fakes. The fake
 * Gmail keeps a list of what it delivered, which is what the tests count.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  outbox: new Map<string, Record<string, unknown>>(),
  pending: new Map<string, Record<string, unknown>>(),
  messages: [] as Array<{ content: string }>,
  /** Fail the next N ActionOutbox `update` calls whose data has this status. */
  failWrites: { status: "", times: 0 },
  /** Fail the next N PendingAction `update` calls. */
  failReports: 0,
}));
const gmailApi = vi.hoisted(() => ({
  delivered: [] as string[],
  answer: vi.fn<() => Promise<unknown>>(),
  options: [] as unknown[],
}));

vi.mock("../db.js", () => {
  type Where = Record<string, unknown>;
  const matches = (row: Where, where: Where): boolean =>
    Object.entries(where).every(([key, want]) => {
      const have = row[key];
      if (want === null || typeof want !== "object") return have === want;
      const cond = want as { lte?: Date; gte?: Date; gt?: Date; notIn?: unknown[]; in?: unknown[] };
      if (cond.lte && (have as Date) > cond.lte) return false;
      if (cond.gte && (have as Date) < cond.gte) return false;
      if (cond.lte || cond.gte) return true;
      if (cond.gt) return (have as Date) > cond.gt;
      if (cond.notIn) return !cond.notIn.includes(have);
      if (cond.in) return cond.in.includes(have);
      return false;
    });
  const rows = (where: Where) => [...store.outbox.values()].filter((r) => matches(r, where));
  const prisma = {
    actionOutbox: {
      findMany: vi.fn(async (a: { where: Where }) => rows(a.where).map((r) => ({ ...r }))),
      findFirst: vi.fn(async (a: { where: Where }) => rows(a.where)[0] ?? null),
      findUnique: vi.fn(async (a: { where: Where }) => rows(a.where)[0] ?? null),
      updateMany: vi.fn(async (a: { where: Where; data: Where }) => {
        const hit = rows(a.where);
        for (const r of hit) Object.assign(r, a.data, { updatedAt: new Date() });
        return { count: hit.length };
      }),
      update: vi.fn(async (a: { where: { id: string }; data: Where }) => {
        if (store.failWrites.times > 0 && a.data.status === store.failWrites.status) {
          store.failWrites.times -= 1;
          throw Object.assign(new Error("Can't reach database server"), { code: "P1001" });
        }
        return Object.assign(store.outbox.get(a.where.id) as Where, a.data);
      }),
    },
    pendingAction: {
      update: vi.fn(async (a: { where: { id: string }; data: Where }) => {
        if (store.failReports > 0) {
          store.failReports -= 1;
          throw Object.assign(new Error("Can't reach database server"), { code: "P1001" });
        }
        return Object.assign(store.pending.get(a.where.id) as Where, a.data);
      }),
      updateMany: vi.fn(async (a: { where: Where; data: Where }) => {
        const hit = [...store.pending.values()].filter((r) => matches(r, a.where));
        for (const r of hit) Object.assign(r, a.data);
        return { count: hit.length };
      }),
      findMany: vi.fn(async (a: { where: Where }) =>
        [...store.pending.values()].filter((r) => matches(r, a.where)),
      ),
      findUnique: vi.fn(async (a: { where: { id: string } }) => store.pending.get(a.where.id)),
    },
    message: {
      create: vi.fn(async (a: { data: { content: string } }) => store.messages.push(a.data)),
    },
    heldSend: {
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    // No kept row has changed (kept-rows.ts).
    $queryRaw: async () => [],
    userToken: {
      findFirst: vi.fn(async () => ({
        id: "t1",
        accessToken: "a",
        refreshToken: "r",
        expiresAt: new Date(Date.now() + 3_600_000),
      })),
    },
    emailMessage: { findFirst: vi.fn(async () => null) },
  };
  return { prisma, db: prisma };
});
vi.mock("../crypto-tokens.js", () => ({
  decryptToken: (v: string) => v,
  decryptOptional: (v: string | null) => v,
  encryptToken: (v: string) => v,
  encryptOptional: (v: string | null) => v,
}));
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials() {}
        on() {}
      },
    },
    calendar: () => ({}),
    gmail: () => ({
      users: {
        messages: {
          send: async (params: { requestBody: { raw: string } }, options?: unknown) => {
            gmailApi.options.push(options);
            const answer = await gmailApi.answer();
            gmailApi.delivered.push(params.requestBody.raw);
            if (answer instanceof Error) throw answer;
            return answer;
          },
        },
      },
    }),
  },
}));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/sent-messages.js", () => ({ recordSentMessage: vi.fn(async () => true) }));
vi.mock("../learning/pattern-learner.js", () => ({ learnFromApproval: vi.fn(async () => {}) }));
vi.mock("../learning/feedback.js", () => ({
  recordFeedback: vi.fn(async () => {}),
  recipientFromToolArgs: () => null,
}));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForPendingAction: vi.fn(async () => {}),
}));

import {
  claimAndRunOutboxRow,
  drainActionOutbox,
  type OutboxRow,
} from "../agentcore/action-outbox.js";
import { approvalOutcome } from "../agentcore/approval-outcome.js";
import { mintReceipt, sendEmailPayloadHash } from "../judge/attention-floor.js";
import { cancelHeldSend, heldSendStatus } from "../mail/send-queue.js";

const MAIL = { to: "boss@corp.com", subject: "Re: hi", body: "sounds good" };
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const MINUTE = 60_000;

/** An error as gaxios raises it: the request it was, and an answer or a socket code. */
function gaxiosError(
  message: string,
  extra: { status?: number; code?: string; url?: string } = {},
): Error {
  return Object.assign(new Error(message), {
    config: { url: extra.url ?? SEND_URL },
    ...(extra.code ? { code: extra.code } : {}),
    ...(extra.status ? { status: extra.status, response: { status: extra.status } } : {}),
  });
}

function approvedSend(overrides: Record<string, unknown> = {}): OutboxRow {
  const row = {
    id: "ob-1",
    pendingActionId: "pa-1",
    userId: "u-1",
    conversationId: "c-1",
    toolName: "send_email",
    toolArgs: MAIL,
    actionReceipt: mintReceipt({
      action: "send_email",
      inputHash: "",
      payloadHash: sendEmailPayloadHash(MAIL),
      target: MAIL.to,
      approvedAt: new Date(),
      approvedBy: "u-1",
    }),
    idempotencyKey: "k-1",
    status: "QUEUED",
    attempts: 0,
    maxAttempts: 5,
    nextAttemptAt: new Date(Date.now() - 1000),
    updatedAt: new Date(),
    lastError: null,
    result: null,
    ...overrides,
  };
  store.outbox.set("ob-1", row);
  store.pending.set("pa-1", {
    id: "pa-1",
    userId: "u-1",
    status: "EXECUTED",
    result: null,
    updatedAt: new Date(),
  });
  return row as unknown as OutboxRow;
}

/** The worker, long enough after everything for any backoff or reclaim to be due. */
async function drainForADay(): Promise<void> {
  for (let i = 1; i <= 8; i += 1) {
    await drainActionOutbox(new Date(Date.now() + i * 180 * MINUTE));
  }
}

const row = () => store.outbox.get("ob-1") as { status: string; lastError: string | null };

function expectShownAsMaybeSent(): void {
  expect(row().status).toBe("DEAD");
  const shown = [store.pending.get("pa-1")?.result, ...store.messages.map((m) => m.content)];
  expect(shown).toHaveLength(2);
  for (const text of shown) {
    expect(text).toMatch(/may already have been sent.*Check Sent/i);
    expect(text).not.toMatch(/fail/i);
  }
}

beforeEach(() => {
  store.outbox.clear();
  store.pending.clear();
  store.messages.length = 0;
  store.failWrites = { status: "", times: 0 };
  store.failReports = 0;
  gmailApi.delivered.length = 0;
  gmailApi.options.length = 0;
  gmailApi.answer.mockReset();
  gmailApi.answer.mockResolvedValue({ data: { id: "g1", threadId: "t1" } });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Gmail accepted the mail and its answer was lost", () => {
  it.each([
    ["a connection reset", gaxiosError("read ECONNRESET", { code: "ECONNRESET" })],
    ["a socket hang up", gaxiosError("socket hang up", { code: "ECONNRESET" })],
    ["a timeout", gaxiosError("network timeout", { code: "TimeoutError" })],
    ["a connect-or-read ETIMEDOUT", gaxiosError("ETIMEDOUT", { code: "ETIMEDOUT" })],
    ["an unreadable answer", gaxiosError("Invalid response body: Premature close")],
    ["a 502", gaxiosError("Bad gateway", { status: 502 })],
    ["a 503", gaxiosError("Service unavailable", { status: 503 })],
    [
      "a 504 that talks about an expired deadline",
      gaxiosError("Deadline expired", { status: 504 }),
    ],
  ])("%s: never sent a second time, and shown as maybe sent", async (_name, lost) => {
    gmailApi.answer.mockResolvedValue(lost);
    const outcome = await claimAndRunOutboxRow(approvedSend());
    await drainForADay();

    expect(gmailApi.delivered).toHaveLength(1);
    expect(outcome).toMatchObject({ kind: "dead", code: "SEND_OUTCOME_UNKNOWN" });
    expectShownAsMaybeSent();
    expect(await heldSendStatus("u-1", "ob-1")).toMatchObject({
      status: "FAILED",
      errorCode: "OUTCOME_UNKNOWN",
    });
  });
});

describe("nothing was sent: the outbox still retries", () => {
  it.each([
    ["DNS", gaxiosError("getaddrinfo ENOTFOUND", { code: "ENOTFOUND" })],
    ["a refused connection", gaxiosError("connect ECONNREFUSED", { code: "ECONNREFUSED" })],
    ["a 429", gaxiosError("Too many requests", { status: 429 })],
    [
      "the token refresh before the send was cut off",
      gaxiosError("socket hang up", {
        code: "ECONNRESET",
        url: "https://oauth2.googleapis.com/token",
      }),
    ],
  ])("%s", async (_name, refused) => {
    gmailApi.answer.mockRejectedValueOnce(refused);
    const outcome = await claimAndRunOutboxRow(approvedSend());
    expect(outcome.kind).toBe("retry");
    await drainForADay();
    expect(gmailApi.delivered).toHaveLength(1);
    expect(row().status).toBe("COMPLETED");
  });

  it("an expired login still asks for a reconnect", async () => {
    gmailApi.answer.mockRejectedValue(gaxiosError("Invalid Credentials", { status: 401 }));
    const outcome = await claimAndRunOutboxRow(approvedSend());
    expect(outcome).toMatchObject({ kind: "dead", error: expect.stringContaining("reconnect") });
  });
});

describe("the mail left but Klorn could not record it", () => {
  it("a database blip after the send is written again, not sent again", async () => {
    store.failWrites = { status: "COMPLETED", times: 1 };
    const outcome = await claimAndRunOutboxRow(approvedSend());
    await drainForADay();
    expect(outcome.kind).toBe("completed");
    expect(row().status).toBe("COMPLETED");
    expect(gmailApi.delivered).toHaveLength(1);
  });

  it("a database that stays down after the send ends as maybe sent", async () => {
    store.failWrites = { status: "COMPLETED", times: 2 };
    await claimAndRunOutboxRow(approvedSend());
    await drainForADay();
    expect(gmailApi.delivered).toHaveLength(1);
    expectShownAsMaybeSent();
  });

  it("an unknown outcome that cannot be recorded is not put back in the queue", async () => {
    store.failWrites = { status: "DEAD", times: 1 };
    gmailApi.answer.mockResolvedValue(gaxiosError("Bad gateway", { status: 502 }));
    approvedSend();
    await drainForADay();
    expect(gmailApi.delivered).toHaveLength(1);
    expectShownAsMaybeSent();
  });

  it("a proposal the database would not take is settled on a later pass", async () => {
    store.failReports = 1;
    gmailApi.answer.mockResolvedValue(gaxiosError("Bad gateway", { status: 502 }));
    await claimAndRunOutboxRow(approvedSend());
    expect(store.pending.get("pa-1")).toMatchObject({ status: "EXECUTED", result: null });
    await drainForADay();
    expect(gmailApi.delivered).toHaveLength(1);
    expectShownAsMaybeSent();
  });

  it("the same for a refused send and for one that went out", async () => {
    store.failReports = 1;
    gmailApi.answer.mockRejectedValueOnce(gaxiosError("Invalid Credentials", { status: 401 }));
    await claimAndRunOutboxRow(approvedSend());
    await drainForADay();
    expect(store.pending.get("pa-1")).toMatchObject({
      status: "FAILED",
      result: expect.stringContaining("reconnect"),
    });

    store.failReports = 1;
    await claimAndRunOutboxRow(approvedSend());
    await drainForADay();
    expect(store.pending.get("pa-1")).toMatchObject({
      status: "EXECUTED",
      result: expect.stringContaining("g1"),
    });
    expect(gmailApi.delivered).toHaveLength(1);
  });

  it("a held send the user cancelled ends as cancelled, never as a failed run", async () => {
    approvedSend({ nextAttemptAt: new Date(Date.now() + MINUTE) });
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.pendingAction.updateMany).mockRejectedValueOnce(new Error("db down"));
    await expect(cancelHeldSend("u-1", "ob-1")).rejects.toThrow("db down");
    await drainForADay();
    expect(store.pending.get("pa-1")).toMatchObject({
      status: "REJECTED",
      result: "Cancelled before sending",
    });
    expect(approvalOutcome(store.pending.get("pa-1") as never)).toBe("CANCELLED");
    expect(store.messages).toHaveLength(0);
    expect(gmailApi.delivered).toHaveLength(0);
  });

  it("reads no outbox row for proposals while none is waiting", async () => {
    await claimAndRunOutboxRow(approvedSend());
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.actionOutbox.findMany).mockClear();
    await drainActionOutbox(new Date(Date.now() + 10 * MINUTE));
    const calls = vi.mocked(prisma.actionOutbox.findMany).mock.calls as unknown[][];
    expect(JSON.stringify(calls)).not.toContain("pendingActionId");
  });

  it("a worker that died between the send and the record is not replayed", async () => {
    approvedSend({
      status: "IN_PROGRESS",
      attempts: 1,
      updatedAt: new Date(Date.now() - 10 * MINUTE),
    });
    const counts = await drainActionOutbox();
    await drainForADay();
    expect(counts).toMatchObject({ dead: 1, reclaimed: 0 });
    expect(gmailApi.delivered).toHaveLength(0);
    expectShownAsMaybeSent();
  });
});

it("the Google client's own retry is off for a send", async () => {
  await claimAndRunOutboxRow(approvedSend());
  expect(gmailApi.options).toEqual([{ retry: false }]);
});
