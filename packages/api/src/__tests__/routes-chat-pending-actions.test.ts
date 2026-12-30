import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { approvalOutcome } from "../agentcore/approval-outcome.js";
import { SendOutcomeUnknownError } from "../mail/providers/send-outcome-unknown.js";

// Auth passthrough — these tests target reject-with-feedback persistence and
// the approve CAS, not the auth layer.
vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async () => {},
  getUserId: () => "test-user-id",
}));

const executeToolCallSpy = vi.fn();
vi.mock("../agentcore/tool-executor.js", () => ({
  executeToolCall: (...args: unknown[]) => executeToolCallSpy(...args),
}));

vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForPendingAction: vi.fn(async () => {}),
}));

vi.mock("../agentcore/action-target.js", () => ({
  resolveActionTarget: vi.fn(async () => null),
}));

const recordFeedbackSpy = vi.fn(async () => {});
vi.mock("../learning/feedback.js", () => ({
  recordFeedback: (...args: unknown[]) => recordFeedbackSpy(...args),
  recipientFromToolArgs: () => null,
}));

vi.mock("../websocket.js", () => ({
  pushNotification: vi.fn(),
}));

// Dynamically imported by the routes — stub so importing them never pulls
// in openai/googleapis.
vi.mock("../learning/pattern-learner.js", () => ({
  learnFromApproval: vi.fn(async () => {}),
  learnFromRejection: vi.fn(async () => {}),
}));
vi.mock("../learning/memory.js", () => ({
  remember: vi.fn(async () => {}),
}));

// In-memory PendingAction row with an atomic compare-and-swap updateMany —
// the same guarantee Postgres gives a conditional UPDATE. findUnique
// deliberately returns a PENDING snapshot every time so two concurrent
// requests both pass the pre-check and the CAS is the only thing standing
// between the user and a double execution.
type Row = {
  id: string;
  userId: string;
  conversationId: string;
  status: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  reasoning: string | null;
  result: string | null;
  rejectionReason: string | null;
  createdAt: Date;
};

const ledger = vi.hoisted(() => ({
  emailFindFirst: vi.fn(),
  labelUpdateMany: vi.fn(),
}));

let row: Row;
let staleReads: boolean;
const updateManyCalls: Array<Record<string, unknown>> = [];

vi.mock("../db.js", () => {
  const pendingAction = {
    findUnique: vi.fn(async () => {
      if (!row) return null;
      // Simulate the read-before-claim race: both concurrent requests see
      // the row as PENDING when staleReads is on.
      return staleReads ? { ...row, status: "PENDING" } : { ...row };
    }),
    updateMany: vi.fn(
      async (args: {
        where: { id: string; status: string; userId?: string };
        data: Record<string, unknown>;
      }) => {
        updateManyCalls.push(args.data);
        if (
          args.where.id !== row.id ||
          args.where.status !== row.status ||
          (args.where.userId !== undefined && args.where.userId !== row.userId)
        ) {
          return { count: 0 };
        }
        row = { ...row, ...(args.data as Partial<Row>) };
        return { count: 1 };
      },
    ),
    update: vi.fn(async (args: { data: Record<string, unknown> }) => {
      row = { ...row, ...(args.data as Partial<Row>) };
      return { ...row };
    }),
    findFirst: vi.fn(async () => null),
  };
  // In-memory ActionOutbox — the approve path now routes through the
  // transactional outbox (T6). One row per pendingActionId; updateMany is the
  // CAS claim (QUEUED→IN_PROGRESS), update writes the terminal state.
  let outboxRow: Record<string, unknown> | null = null;
  const actionOutbox = {
    create: vi.fn(async (args: { data: Record<string, unknown> }) => {
      outboxRow = { ...args.data, id: "ob-1", attempts: 0, updatedAt: new Date() };
      return { ...outboxRow };
    }),
    findUnique: vi.fn(async () => (outboxRow ? { ...outboxRow } : null)),
    findMany: vi.fn(async () => []),
    updateMany: vi.fn(
      async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!outboxRow) return { count: 0 };
        if (args.where.status && outboxRow.status !== args.where.status) return { count: 0 };
        outboxRow = { ...outboxRow, ...args.data };
        return { count: 1 };
      },
    ),
    update: vi.fn(async (args: { data: Record<string, unknown> }) => {
      outboxRow = { ...(outboxRow ?? {}), ...args.data };
      return { ...outboxRow };
    }),
  };
  const prisma = {
    pendingAction,
    actionOutbox,
    message: { create: vi.fn(async () => ({ id: "m-new" })) },
    conversation: { findUnique: vi.fn(async () => null), update: vi.fn(async () => ({})) },
    automationConfig: { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) },
    attentionItem: { updateMany: vi.fn(async () => ({ count: 0 })) },
    // An approved reply stamps REPLIED (judge/user-outcome.ts noteReplyIfSent).
    emailMessage: { findFirst: ledger.emailFindFirst },
    decisionLabel: { updateMany: ledger.labelUpdateMany },
    // The approve route claims the PA and enqueues in one transaction; the
    // mock runs the callback against the same prisma object (no real txn).
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: { maxWait: 10_000, timeout: 15_000 } };
});

async function buildApp() {
  const { chatRoutes } = await import("../routes/chat-pending-actions.js");
  const app = Fastify();
  await app.register(chatRoutes, { prefix: "/api/chat" });
  return app;
}

function makeRow(overrides: Partial<Row> = {}): Row {
  return {
    id: "pa-1",
    userId: "test-user-id",
    conversationId: "c-1",
    status: "PENDING",
    toolName: "create_event",
    toolArgs: { summary: "Standup", start_time: "2026-06-13T09:00:00Z" },
    reasoning: null,
    result: null,
    rejectionReason: null,
    createdAt: new Date(),
    ...overrides,
  };
}

beforeEach(() => {
  row = makeRow();
  staleReads = false;
  updateManyCalls.length = 0;
  executeToolCallSpy.mockReset();
  executeToolCallSpy.mockResolvedValue("ok");
  recordFeedbackSpy.mockClear();
  ledger.emailFindFirst.mockReset();
  ledger.emailFindFirst.mockResolvedValue({ id: "email-1" });
  ledger.labelUpdateMany.mockReset();
  ledger.labelUpdateMany.mockResolvedValue({ count: 1 });
});

describe("POST /api/chat/pending-actions/:actionId/reject — reject with feedback", () => {
  it("persists the trimmed rejection reason on the PendingAction row", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/reject",
      payload: { reason: "  Wrong recipient — never email this person  " },
    });

    expect(res.statusCode).toBe(200);
    expect(row.status).toBe("REJECTED");
    expect(row.rejectionReason).toBe("Wrong recipient — never email this person");
    await app.close();
  });

  it("still rejects without a reason (back-compat) and leaves rejectionReason null", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/reject",
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(row.status).toBe("REJECTED");
    expect(row.rejectionReason).toBeNull();
    await app.close();
  });

  it("rejects a whitespace-only reason with 400", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/reject",
      payload: { reason: "   " },
    });

    expect(res.statusCode).toBe(400);
    expect(row.status).toBe("PENDING");
    await app.close();
  });

  it("rejects a reason longer than 500 chars with 400", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/reject",
      payload: { reason: "x".repeat(501) },
    });

    expect(res.statusCode).toBe(400);
    expect(row.status).toBe("PENDING");
    await app.close();
  });

  it("passes the reason into the feedback ledger as evidence", async () => {
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/reject",
      payload: { reason: "Too aggressive follow-up" },
    });

    expect(recordFeedbackSpy).toHaveBeenCalledWith(
      expect.objectContaining({ signal: "REJECTED", evidence: "Too aggressive follow-up" }),
    );
    await app.close();
  });
});

describe("POST /api/chat/pending-actions/:actionId/edited-sent — edited and sent by the user", () => {
  it("closes the proposal without running it and records EDITED, not REJECTED", async () => {
    row = makeRow({ toolName: "send_email", toolArgs: { to: "a@b.c", subject: "Hi", body: "Yo" } });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/edited-sent",
    });

    expect(res.statusCode).toBe(200);
    expect(row.status).toBe("REJECTED");
    expect(row.result).toBe("Edited and sent by the user");
    // No reason: rejection-hint.ts only reads rows with one, so this never
    // comes back to the agent as a "no".
    expect(row.rejectionReason).toBeNull();
    expect(executeToolCallSpy).not.toHaveBeenCalled();
    expect(recordFeedbackSpy).toHaveBeenCalledWith(
      expect.objectContaining({ signal: "EDITED", sourceId: "pa-1" }),
    );
    expect(recordFeedbackSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ signal: "REJECTED" }),
    );
    await app.close();
  });

  it("refuses an action that is no longer pending", async () => {
    row = makeRow({ status: "EXECUTED" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/edited-sent",
    });
    expect(res.statusCode).toBe(400);
    expect(recordFeedbackSpy).not.toHaveBeenCalled();
    await app.close();
  });

  it("answers 404 for another user's action", async () => {
    row = makeRow({ userId: "someone-else" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/edited-sent",
    });
    expect(res.statusCode).toBe(404);
    expect(row.status).toBe("PENDING");
    await app.close();
  });
});

describe("POST /api/chat/pending-actions/:actionId/approve — execution idempotency", () => {
  it("executes exactly once when two approve requests race past the pre-check", async () => {
    staleReads = true; // both requests read status=PENDING before either claims
    const app = await buildApp();

    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: "/api/chat/pending-actions/pa-1/approve", payload: {} }),
      app.inject({ method: "POST", url: "/api/chat/pending-actions/pa-1/approve", payload: {} }),
    ]);

    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    expect(executeToolCallSpy).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("replays the persisted toolArgs deterministically (no re-generation)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(executeToolCallSpy).toHaveBeenCalledWith(
      "test-user-id",
      "create_event",
      { summary: "Standup", start_time: "2026-06-13T09:00:00Z" },
      null,
      // The executor checks this approval itself before it changes the calendar.
      { approvedActionId: "pa-1" },
    );
    await app.close();
  });

  it.each([
    ["create_event", false],
    ["delete_event", false],
    ["send_email", false],
    ["create_note", true],
  ])('"always allow" on an approved %s is saved only for a pre-approvable tool (saved: %s)', async (toolName, saved) => {
    row = makeRow({ toolName, toolArgs: {} });
    const { prisma } = (await import("../db.js")) as unknown as {
      prisma: { automationConfig: { upsert: ReturnType<typeof vi.fn> } };
    };
    prisma.automationConfig.upsert.mockClear();

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: { autoAllow: true },
    });

    expect(res.statusCode).toBe(200);
    expect(prisma.automationConfig.upsert).toHaveBeenCalledTimes(saved ? 1 : 0);
    await app.close();
  });

  it("claims with pool-sized $transaction options — the default maxWait (2s) turned pool starvation into P2028 500s (#845)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });
    expect(res.statusCode).toBe(200);

    const { prisma } = (await import("../db.js")) as unknown as {
      prisma: { $transaction: ReturnType<typeof vi.fn> };
    };
    const opts = prisma.$transaction.mock.calls[0][1] as
      | { maxWait?: number; timeout?: number }
      | undefined;
    expect(opts?.maxWait).toBeGreaterThanOrEqual(10_000);
    expect(opts?.timeout).toBeGreaterThanOrEqual(15_000);
    await app.close();
  });

  it("refuses to approve an action that is already EXECUTED", async () => {
    row = makeRow({ status: "EXECUTED" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("ACTION_ALREADY_DECIDED");
    expect(executeToolCallSpy).not.toHaveBeenCalled();
    await app.close();
  });

  it("refuses an old receipt undo_ proposal cleanly: 410, nothing claimed or run", async () => {
    // A receipt undo used to write `undo_<tool>` rows that nothing can execute
    // (the executor answered "Unknown function"). Undo now runs from the receipt.
    row = makeRow({ toolName: "undo_create_event" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(410);
    expect(res.json().code).toBe("UNDO_PROPOSAL_RETIRED");
    expect(res.json().error).not.toContain("Unknown function");
    expect(executeToolCallSpy).not.toHaveBeenCalled();
    expect(updateManyCalls).toEqual([]);
    expect(row.status).toBe("PENDING");
    await app.close();
  });

  it.each([
    "archive_email",
    "delete_email",
  ])("refuses a stored agent %s proposal cleanly: 410, nothing claimed or run", async (toolName) => {
    // The AUTO prompt once offered these, and before the offered-tools check
    // the risk gate turned such a call into a proposal. No executor exists:
    // approving one used to dead-letter as a 500 "Unknown function".
    row = makeRow({ toolName, toolArgs: { email_id: "msg-1" } });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(410);
    expect(res.json().code).toBe("AGENT_MAIL_TOOL_RETIRED");
    expect(res.json().error).not.toContain("Unknown function");
    expect(res.json().error).not.toContain(toolName);
    expect(executeToolCallSpy).not.toHaveBeenCalled();
    expect(updateManyCalls).toEqual([]);
    expect(row.status).toBe("PENDING");
    await app.close();
  });

  it("dead-letters a permanent tool error (500 FAILED, no retry)", async () => {
    executeToolCallSpy.mockRejectedValueOnce(new Error("missing required field: to"));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe("ACTION_FAILED");
    expect(row.status).toBe("FAILED");
    expect(executeToolCallSpy).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("says a send whose answer was lost is unknown, not failed", async () => {
    executeToolCallSpy.mockRejectedValueOnce(new SendOutcomeUnknownError());
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "The message may already have been sent. Check Sent Items before retrying.",
      code: "SEND_OUTCOME_UNKNOWN",
    });
    expect(approvalOutcome(row)).toBe("UNKNOWN");
    expect(executeToolCallSpy).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("queues a transient tool failure for retry instead of failing (200, stays EXECUTED)", async () => {
    // T6 behavior change: a transient blip no longer drops the action to
    // FAILED — the row stays claimed and the worker retries it.
    executeToolCallSpy.mockRejectedValueOnce(new Error("503 upstream unavailable"));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, queued: true });
    expect(row.status).toBe("EXECUTED"); // claimed, not FAILED
    expect(executeToolCallSpy).toHaveBeenCalledTimes(1);
    await app.close();
  });
});

describe("POST /api/chat/pending-actions/:actionId/approve — decision ledger", () => {
  const REPLY_ARGS = {
    to: "boss@corp.example",
    subject: "Re: Q4",
    body: "Sounds good.",
    in_reply_to_email_id: "gmail-77",
  };
  const approve = async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });
    await app.close();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    return res;
  };

  it("stamps REPLIED once on the answered mail when the approved reply went out", async () => {
    row = makeRow({ toolName: "send_email", toolArgs: REPLY_ARGS });
    const before = new Date();
    const res = await approve();

    expect(res.statusCode).toBe(200);
    // Proof the send happened: markEmailReplied set repliedAt during this approval.
    const where = ledger.emailFindFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      userId: "test-user-id",
      OR: [{ id: "gmail-77" }, { gmailId: "gmail-77" }],
    });
    expect(where.repliedAt.gte.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(ledger.labelUpdateMany.mock.calls.map((c) => c[0])).toEqual([
      {
        where: { userId: "test-user-id", source: "EMAIL", sourceId: "email-1", repliedAt: null },
        data: { repliedAt: expect.any(Date) },
      },
    ]);
  });

  it("stamps nothing when the send left no fresh repliedAt (refused by the provider)", async () => {
    row = makeRow({ toolName: "send_email", toolArgs: REPLY_ARGS });
    ledger.emailFindFirst.mockResolvedValue(null);
    await approve();
    expect(ledger.labelUpdateMany).not.toHaveBeenCalled();
  });

  it("looks nothing up for a new mail or a non-mail action", async () => {
    const { in_reply_to_email_id: _drop, ...newMail } = REPLY_ARGS;
    row = makeRow({ toolName: "send_email", toolArgs: newMail });
    await approve();
    row = makeRow();
    await approve();
    expect(ledger.emailFindFirst).not.toHaveBeenCalled();
  });

  it("stamps nothing while the send is only queued for retry", async () => {
    row = makeRow({ toolName: "send_email", toolArgs: REPLY_ARGS });
    executeToolCallSpy.mockRejectedValueOnce(new Error("503 upstream unavailable"));
    const res = await approve();
    expect(res.json()).toMatchObject({ queued: true });
    expect(ledger.emailFindFirst).not.toHaveBeenCalled();
  });

  it("answers exactly the same when the ledger write fails", async () => {
    row = makeRow({ toolName: "send_email", toolArgs: REPLY_ARGS });
    const ok = await approve();
    row = makeRow({ toolName: "send_email", toolArgs: REPLY_ARGS });
    ledger.labelUpdateMany.mockRejectedValue(new Error("ledger down"));
    const failed = await approve();

    expect(failed.statusCode).toBe(ok.statusCode);
    expect(failed.body).toBe(ok.body);
  });
});

// Another user's action or conversation gets the answer a missing id gets: a
// 403 there said the id exists and is someone's.
describe("another user's ids answer the not-found 404", () => {
  async function missingAnswer(url: string, payload?: Record<string, unknown>) {
    const kept = row;
    row = null as unknown as Row;
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url, ...(payload ? { payload } : {}) });
    await app.close();
    row = kept;
    return res;
  }

  it.each([
    ["approve", "/api/chat/pending-actions/pa-1/approve", undefined],
    ["reject", "/api/chat/pending-actions/pa-1/reject", { reason: "not mine" }],
  ] as const)("%s: 404 like a missing action, and nothing changes", async (_n, url, payload) => {
    const absent = await missingAnswer(url, payload);
    row = makeRow({ userId: "someone-else" });
    const before = { ...row };
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url, ...(payload ? { payload } : {}) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Action not found" });
    expect(res.json()).toEqual(absent.json());
    expect(row).toEqual(before);
    expect(updateManyCalls).toEqual([]);
    expect(executeToolCallSpy).not.toHaveBeenCalled();
    expect(recordFeedbackSpy).not.toHaveBeenCalled();
    await app.close();
  });

  // Defense in depth: the ownership read above is what keeps another user's
  // row out today; the write names the caller as well, so a claim can never
  // land on a row the read did not prove is theirs.
  it.each([
    ["approve", "/api/chat/pending-actions/pa-1/approve", undefined],
    ["reject", "/api/chat/pending-actions/pa-1/reject", { reason: "not mine" }],
  ] as const)("%s: the claim itself is scoped to the caller", async (_n, url, payload) => {
    const { prisma } = await import("../db.js");
    // The read sees the caller's row; the row the claim reaches is someone else's.
    vi.mocked(prisma.pendingAction.findUnique).mockResolvedValueOnce(makeRow() as never);
    row = makeRow({ userId: "someone-else" });
    const before = { ...row };
    const app = await buildApp();

    const res = await app.inject({ method: "POST", url, ...(payload ? { payload } : {}) });

    expect(res.statusCode).toBe(409);
    expect(vi.mocked(prisma.pendingAction.updateMany).mock.calls.at(-1)?.[0]).toMatchObject({
      where: { id: "pa-1", userId: "test-user-id", status: "PENDING" },
    });
    expect(row).toEqual(before);
    expect(executeToolCallSpy).not.toHaveBeenCalled();
    await app.close();
  });

  it("approve: the receipt write is scoped to the caller too", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.pendingAction.update).mockClear();
    row = makeRow({
      toolName: "send_email",
      toolArgs: { to: "boss@corp.example", subject: "Re: Q4", body: "Sounds good." },
    });
    const app = await buildApp();

    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    const receiptWrites = vi
      .mocked(prisma.pendingAction.update)
      .mock.calls.filter(([args]) => "actionReceipt" in (args as { data: object }).data);
    expect(receiptWrites).toHaveLength(1);
    expect(receiptWrites[0]?.[0]).toMatchObject({ where: { id: "pa-1", userId: "test-user-id" } });
    await app.close();
  });

  it("a conversation of another user: 404 like a missing one", async () => {
    const { prisma } = await import("../db.js");
    const url = "/api/chat/conversations/c-1/pending-actions";
    const app = await buildApp();
    const absent = await app.inject({ method: "GET", url });
    vi.mocked(prisma.conversation.findUnique).mockResolvedValueOnce({
      id: "c-1",
      userId: "someone-else",
    } as never);
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Conversation not found" });
    expect(res.json()).toEqual(absent.json());
    await app.close();
  });
});

describe("POST /api/chat/pending-actions/:actionId/snooze", () => {
  it("snoozes the queue entry by the caller's id as well as the action's", async () => {
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.pendingAction.findFirst).mockResolvedValueOnce({
      id: "pa-1",
      toolName: "create_event",
      conversationId: "c-1",
      toolArgs: {},
    } as never);
    const attentionUpdate = vi.mocked(prisma.attentionItem.updateMany);
    attentionUpdate.mockClear();
    const snoozeUntil = new Date(Date.now() + 60 * 60_000).toISOString();

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/snooze",
      payload: { snoozeUntil },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    expect(attentionUpdate).toHaveBeenCalledTimes(1);
    expect(attentionUpdate.mock.calls[0]?.[0]).toMatchObject({
      where: { userId: "test-user-id", source: "PENDING_ACTION", sourceId: "pa-1" },
      data: { status: "SNOOZED" },
    });
  });
});
