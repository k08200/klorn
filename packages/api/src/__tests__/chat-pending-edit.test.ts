import Fastify from "fastify";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Editing a prepared send before approval (A6, CHAT_DRAFT_EDIT_ENABLED):
// PENDING send_email only, owner-scoped, re-validated like the model's
// proposal, audited as an EDITED feedback row (no content), and the approve
// route's ActionReceipt pins the FINAL content — including an edit that lands
// between approve's first read and its claim.

vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async () => {},
  getUserId: () => "user-1",
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: vi.fn(async () => {}),
  requireEntitled: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForPendingAction: vi.fn() }));
vi.mock("../agentcore/action-target.js", () => ({ resolveActionTarget: vi.fn(async () => null) }));
vi.mock("../judge/user-outcome.js", () => ({ noteReplyIfSent: vi.fn() }));

const recordFeedback = vi.fn(async (_input: Record<string, unknown>) => {});
vi.mock("../learning/feedback.js", () => ({
  recordFeedback: (input: Record<string, unknown>) => recordFeedback(input),
  recipientFromToolArgs: (args: { to?: string }) => args?.to ?? null,
}));

const enqueueAction = vi.fn(async (_tx: unknown, _row: Record<string, unknown>) => {});
vi.mock("../agentcore/action-outbox.js", () => ({
  enqueueAction: (tx: unknown, row: Record<string, unknown>) => enqueueAction(tx, row),
  claimAndRunOutboxRow: vi.fn(async () => ({ kind: "completed", result: "sent" })),
}));

type Row = {
  id: string;
  userId: string;
  conversationId: string;
  status: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  reasoning: string | null;
};
let row: Row;
/** Simulates another request's edit landing between approve's read and its claim. */
let editDuringApprove: Record<string, unknown> | null = null;

const emailFindFirst = vi.fn(async (): Promise<unknown> => ({ id: "email-1" }));

vi.mock("../db.js", () => {
  const pendingAction = {
    findFirst: vi.fn(async (args: { where: { id: string; userId?: string } }) =>
      row && args.where.id === row.id && (!args.where.userId || args.where.userId === row.userId)
        ? { ...row }
        : null,
    ),
    findUnique: vi.fn(async () => (row ? { ...row } : null)),
    updateMany: vi.fn(
      async (args: {
        where: { id: string; userId?: string; status?: string };
        data: Partial<Row>;
      }) => {
        if (args.where.id !== row.id) return { count: 0 };
        if (args.where.userId && args.where.userId !== row.userId) return { count: 0 };
        if (args.where.status && args.where.status !== row.status) return { count: 0 };
        if (editDuringApprove && args.data.status === "EXECUTED") {
          row = { ...row, toolArgs: { ...row.toolArgs, ...editDuringApprove } };
          editDuringApprove = null;
        }
        row = { ...row, ...args.data };
        return { count: 1 };
      },
    ),
    update: vi.fn(async (args: { data: Partial<Row> }) => {
      row = { ...row, ...args.data };
      return { ...row };
    }),
  };
  const prisma = {
    // Google is connected.
    userToken: { findFirst: async () => ({ id: "google" }) },
    pendingAction,
    actionOutbox: { findUnique: vi.fn(async () => ({ id: "ob-1", pendingActionId: "pa-1" })) },
    emailMessage: { findFirst: emailFindFirst },
    linkedInboxAccount: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "work"
          ? { email: "w@x.com", provider: "GOOGLE", needsReconnect: false }
          : null,
      ),
    },
    automationConfig: { findUnique: vi.fn(async () => null), upsert: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: {} };
});

import { draftVersion } from "../agentcore/approval-outcome.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";

// Cold-importing the route pulls in most of the api; under load that alone can
// pass the 60 s test timeout, so the first test would fail for no reason of
// its own. Pay it once here with room to spare.
beforeAll(async () => {
  await import("../routes/chat-pending-actions.js");
}, 180_000);

async function buildApp() {
  const { chatRoutes } = await import("../routes/chat-pending-actions.js");
  const app = Fastify();
  await app.register(chatRoutes, { prefix: "/api/chat" });
  return app;
}

const ORIGINAL = {
  to: "ana@x.com",
  subject: "Re: Invoice",
  body: "Thanks, paying Friday.",
  in_reply_to_email_id: "email-1",
};

beforeEach(() => {
  row = {
    id: "pa-1",
    userId: "user-1",
    conversationId: "c-1",
    status: "PENDING",
    toolName: "send_email",
    toolArgs: { ...ORIGINAL },
    reasoning: "Reply to ana@x.com: Re: Invoice",
  };
  editDuringApprove = null;
  recordFeedback.mockClear();
  enqueueAction.mockClear();
  emailFindFirst.mockReset();
  emailFindFirst.mockResolvedValue({ id: "email-1" });
  process.env.CHAT_DRAFT_EDIT_ENABLED = "true";
  delete process.env.ROLLOUT_COHORT_USER_IDS;
});

async function patch(payload: unknown, id = "pa-1") {
  const app = await buildApp();
  const res = await app.inject({
    method: "PATCH",
    url: `/api/chat/pending-actions/${id}`,
    payload: payload as Record<string, unknown>,
  });
  await app.close();
  return res;
}

describe("PATCH /api/chat/pending-actions/:id", () => {
  it("is 404 while CHAT_DRAFT_EDIT_ENABLED is closed (and for users outside the cohort)", async () => {
    delete process.env.CHAT_DRAFT_EDIT_ENABLED;
    expect((await patch({ body: "x" })).statusCode).toBe(404);
    process.env.CHAT_DRAFT_EDIT_ENABLED = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    expect((await patch({ body: "x" })).statusCode).toBe(404);
    expect(row.toolArgs).toEqual(ORIGINAL);
  });

  it("keeps the account the server chose, also for a mail that answers none", async () => {
    const { in_reply_to_email_id: _none, ...fresh } = ORIGINAL;
    row.toolArgs = { ...fresh, from_inbox: "work" };
    expect((await patch({ body: "New text." })).statusCode).toBe(200);
    expect(row.toolArgs).toEqual({ ...fresh, body: "New text.", from_inbox: "work" });
    row.toolArgs = { ...fresh, from_inbox: "gone" };
    expect((await patch({ body: "Newer." })).statusCode).toBe(400);
  });

  it("edits the draft, keeps the reply target, and audits fields + digests only", async () => {
    const res = await patch({ subject: "Re: Invoice #42", body: "Paying Thursday instead." });
    expect(res.statusCode).toBe(200);
    expect(row.toolArgs).toEqual({
      to: "ana@x.com",
      subject: "Re: Invoice #42",
      body: "Paying Thursday instead.",
      in_reply_to_email_id: "email-1",
    });
    expect(row.reasoning).toBe("Reply to ana@x.com: Re: Invoice #42");
    expect(res.json()).toMatchObject({ id: "pa-1", toolArgs: row.toolArgs });
    expect(recordFeedback).toHaveBeenCalledTimes(1);
    const audit = recordFeedback.mock.calls[0]?.[0] as { signal: string; evidence: string };
    expect(audit).toMatchObject({ signal: "EDITED", source: "PENDING_ACTION", sourceId: "pa-1" });
    const evidence = JSON.parse(audit.evidence);
    expect(evidence.edited).toEqual(["subject", "body"]);
    expect(evidence.before).not.toBe(evidence.after);
    expect(audit.evidence).not.toContain("Thursday");
  });

  it("re-validates like a proposal: bad address, multi-line subject, empty body", async () => {
    for (const payload of [
      { to: "not an address" },
      { subject: "a\nBcc: x@y.com" },
      { body: "  " },
    ]) {
      const res = await patch(payload);
      expect(res.statusCode).toBe(400);
    }
    expect(row.toolArgs).toEqual(ORIGINAL);
    expect(recordFeedback).not.toHaveBeenCalled();
  });

  it("refuses when the replied-to mail is no longer the user's", async () => {
    emailFindFirst.mockResolvedValue(null);
    const res = await patch({ body: "New body" });
    expect(res.statusCode).toBe(400);
    expect(row.toolArgs).toEqual(ORIGINAL);
  });

  it("only a PENDING send_email of the caller", async () => {
    row = { ...row, status: "EXECUTED" };
    expect((await patch({ body: "x" })).statusCode).toBe(409);
    row = { ...row, status: "PENDING", toolName: "create_event" };
    expect((await patch({ body: "x" })).statusCode).toBe(400);
    row = { ...row, toolName: "send_email", userId: "someone-else" };
    expect((await patch({ body: "x" })).statusCode).toBe(404);
  });

  it("rejects an empty edit body", async () => {
    expect((await patch({})).statusCode).toBe(400);
  });

  it("an edit that changes nothing writes nothing", async () => {
    const res = await patch({ body: ORIGINAL.body });
    expect(res.statusCode).toBe(200);
    expect(recordFeedback).not.toHaveBeenCalled();
  });
});

describe("approve after an edit", () => {
  async function approve(payload?: Record<string, unknown>) {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/pending-actions/pa-1/approve",
      ...(payload ? { payload } : {}),
    });
    await app.close();
    return res;
  }

  it("pins the receipt to the edited content", async () => {
    await patch({ body: "Edited body." });
    const res = await approve();
    expect(res.statusCode).toBe(200);
    const queued = enqueueAction.mock.calls[0]?.[1] as {
      toolArgs: typeof ORIGINAL;
      actionReceipt: { payloadHash: string };
    };
    expect(queued.toolArgs.body).toBe("Edited body.");
    expect(queued.actionReceipt.payloadHash).toBe(
      sendEmailPayloadHash({ to: ORIGINAL.to, subject: ORIGINAL.subject, body: "Edited body." }),
    );
  });

  it("uses the content as claimed when an edit lands between approve's read and its claim", async () => {
    editDuringApprove = { body: "Last-second edit." };
    await approve();
    const queued = enqueueAction.mock.calls[0]?.[1] as {
      toolArgs: typeof ORIGINAL;
      actionReceipt: { payloadHash: string };
    };
    expect(queued.toolArgs.body).toBe("Last-second edit.");
    expect(queued.actionReceipt.payloadHash).toBe(
      sendEmailPayloadHash({
        to: ORIGINAL.to,
        subject: ORIGINAL.subject,
        body: "Last-second edit.",
      }),
    );
  });

  it("runs the version the user confirmed", async () => {
    const res = await approve({ draftVersion: draftVersion("send_email", ORIGINAL) });
    expect(res.statusCode).toBe(200);
    expect(enqueueAction).toHaveBeenCalledTimes(1);
  });

  it("refuses a version another device has edited since, and claims nothing", async () => {
    const shown = draftVersion("send_email", ORIGINAL);
    await patch({ body: "Edited elsewhere." });
    const res = await approve({ draftVersion: shown });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("DRAFT_CHANGED");
    expect(row.status).toBe("PENDING");
    expect(enqueueAction).not.toHaveBeenCalled();
  });

  it("refuses when the edit lands between the read and the claim", async () => {
    // The mock has no rollback; in Postgres the throw also undoes the claim.
    editDuringApprove = { to: "someone-else@x.com" };
    const res = await approve({ draftVersion: draftVersion("send_email", ORIGINAL) });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("DRAFT_CHANGED");
    expect(enqueueAction).not.toHaveBeenCalled();
  });

  it("takes null, which the list gives for anything but a mail, as no version", async () => {
    const res = await approve({ draftVersion: null });
    expect(res.statusCode).toBe(200);
    expect(enqueueAction).toHaveBeenCalledTimes(1);
  });

  it("answers 400 for a version that is not text", async () => {
    const res = await approve({ draftVersion: 3 });
    expect(res.statusCode).toBe(400);
    expect(row.status).toBe("PENDING");
  });
});
