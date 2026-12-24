/**
 * docs/design/mail-cleanup-actions.md (PR2): the /api/email/actions routes.
 *   - while MAIL_CLEANUP_ENABLED is off every route is Fastify's default 404, even
 *     unauthenticated; in cohort mode only the cohort gets in;
 *   - spam / not spam also need MAIL_SPAM_ACTIONS_ENABLED;
 *   - the envelope { success, data?, error?, code? };
 *   - ids ≤ 100; a plan is single use, expires, pins its ids (409s); a plan or
 *     batch of another user is a 404 exactly like a missing one;
 *   - per-mail failures come back as failed[].code.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const m = vi.hoisted(() => ({
  execute: vi.fn(),
  resume: vi.fn(async () => {}),
  undo: vi.fn(),
  resolveSelector: vi.fn(),
  planFindFirst: vi.fn(),
  planCreate: vi.fn(async () => ({ id: "plan-1" })),
  planUpdateMany: vi.fn(async () => ({ count: 1 })),
  batchFindMany: vi.fn(async () => []),
  groupBy: vi.fn(async () => []),
  emailFindMany: vi.fn(async () => []),
  itemGroupBy: vi.fn(async () => []),
}));

vi.mock("../mail/mail-actions.js", () => ({
  executeMailAction: m.execute,
  resumeStaleBatches: m.resume,
}));
vi.mock("../mail/mail-action-undo.js", () => ({ undoMailBatch: m.undo }));
vi.mock("../mail/mail-action-plan.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-action-plan.js")>();
  return { ...original, resolveSelector: m.resolveSelector };
});
vi.mock("../db.js", () => {
  const prisma = {
    mailActionPlan: {
      findFirst: m.planFindFirst,
      findMany: vi.fn(async () => []),
      create: m.planCreate,
      updateMany: m.planUpdateMany,
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    mailActionBatch: { findMany: m.batchFindMany },
    mailActionItem: { groupBy: m.itemGroupBy },
    emailMessage: { groupBy: m.groupBy, findMany: m.emailFindMany },
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        email: "t@example.com",
        role: "USER",
        sessionsInvalidatedAt: null,
      })),
    },
    device: {
      findUnique: vi.fn(async () => ({
        id: "d1",
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const TOKEN = signToken({ userId: "user-1", email: "t@example.com" });
const auth = () => ({ authorization: `Bearer ${TOKEN}` });
const HASH = "a".repeat(64);

async function buildApp() {
  const { emailActionRoutes } = await import("../routes/email-actions.js");
  const app = Fastify();
  await app.register(emailActionRoutes, { prefix: "/api/email/actions" });
  return app;
}

function livePlan(over: Record<string, unknown> = {}) {
  return {
    action: "archive",
    emailIds: ["e1", "e2"],
    idsHash: HASH,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    cancelledAt: null,
    ...over,
  };
}

const DONE = { batchId: "b1", status: "DONE", requested: 2, succeeded: 2, failed: [] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
  vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
  m.execute.mockResolvedValue(DONE);
  m.planUpdateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe("chat plans (PR6)", () => {
  it.each([
    "CHAT",
    "TELEGRAM",
  ])("a %s plan is not confirmable here: 404, nothing runs, the plan stays unused", async (source) => {
    m.planFindFirst.mockResolvedValueOnce(livePlan({ source }));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ success: false, code: "NOT_FOUND" });
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.planUpdateMany).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    "block",
    "unsubscribe",
  ])("a chat %s plan never runs as a mail action", async (action) => {
    m.planFindFirst.mockResolvedValueOnce(livePlan({ action, source: "UI" }));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(404);
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("flags", () => {
  it.each([
    ["POST", "/api/email/actions", { action: "archive", ids: ["e1"] }],
    ["POST", "/api/email/actions/plan", { action: "archive", selector: { lanes: ["INFO"] } }],
    ["POST", "/api/email/actions/plans/p1/confirm", { idsHash: HASH }],
    ["POST", "/api/email/actions/plans/p1/cancel", undefined],
    ["POST", "/api/email/actions/b1/undo", undefined],
    ["GET", "/api/email/actions", undefined],
  ] as const)("off: %s %s is the default 404, unauthenticated too", async (method, url, payload) => {
    vi.stubEnv("MAIL_CLEANUP_ENABLED", "");
    const app = await buildApp();
    const res = await app.inject({ method, url, payload });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      message: `Route ${method}:${url} not found`,
      error: "Not Found",
      statusCode: 404,
    });
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("cohort mode lets only the cohort in", async () => {
    vi.stubEnv("MAIL_CLEANUP_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/actions", headers: auth() });
    expect(res.statusCode).toBe(404);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-1");
    const ok = await app.inject({ method: "GET", url: "/api/email/actions", headers: auth() });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("spam needs MAIL_SPAM_ACTIONS_ENABLED as well", async () => {
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "");
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions",
      headers: auth(),
      payload: { action: "spam", ids: ["e1"] },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ success: false, code: "NOT_FOUND" });
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("POST /api/email/actions", () => {
  it("runs an explicit selection and answers the envelope with failed[].code", async () => {
    m.execute.mockResolvedValue({
      ...DONE,
      status: "PARTIAL",
      succeeded: 1,
      failed: [{ id: "e2", code: "PROVIDER_RATE_LIMITED" }],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions",
      headers: auth(),
      payload: { action: "trash", ids: ["e1", "e2"] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      data: {
        ...DONE,
        status: "PARTIAL",
        succeeded: 1,
        failed: [{ id: "e2", code: "PROVIDER_RATE_LIMITED" }],
      },
    });
    expect(m.execute).toHaveBeenCalledWith({
      userId: "user-1",
      action: "trash",
      source: "UI",
      emailIds: ["e1", "e2"],
      explicit: true,
    });
    await app.close();
  });

  it("refuses more than 100 ids, an unknown action and a mixed body", async () => {
    const app = await buildApp();
    const tooMany = Array.from({ length: 101 }, (_, i) => `e${i}`);
    for (const payload of [
      { action: "archive", ids: tooMany },
      { action: "delete_forever", ids: ["e1"] },
      { action: "archive", ids: ["e1"], planId: "p1", idsHash: HASH },
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/email/actions",
        headers: auth(),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("plans", () => {
  it("a dry run answers the plan; a refused selector says why with a code", async () => {
    m.resolveSelector.mockResolvedValueOnce({ ok: true, ids: ["e1", "e2"] });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plan",
      headers: auth(),
      payload: { action: "archive", selector: { lanes: ["INFO", "SILENT"], promotional: true } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      success: true,
      data: { planId: "plan-1", action: "archive", count: 2, idsHash: expect.any(String) },
    });

    m.resolveSelector.mockResolvedValueOnce({ ok: false, refused: "NOT_NARROWED" });
    const refused = await app.inject({
      method: "POST",
      url: "/api/email/actions/plan",
      headers: auth(),
      payload: { action: "archive", selector: { account: "primary" } },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ success: false, code: "NOT_NARROWED" });
    await app.close();
  });

  it("confirm runs the pinned ids once, as a selector action (no learning stamp)", async () => {
    m.planFindFirst.mockResolvedValue(livePlan());
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(200);
    expect(m.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "archive",
        emailIds: ["e1", "e2"],
        explicit: false,
        planId: "p1",
      }),
    );
    expect(m.planFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "p1", userId: "user-1" } }),
    );
    await app.close();
  });

  it.each([
    ["used", { consumedAt: new Date() }, "PLAN_USED"],
    ["cancelled", { cancelledAt: new Date() }, "PLAN_CANCELLED"],
    ["expired", { expiresAt: new Date(Date.now() - 1) }, "PLAN_EXPIRED"],
    ["changed", { idsHash: "b".repeat(64) }, "PLAN_MISMATCH"],
  ] as const)("a %s plan is a 409", async (_name, over, code) => {
    m.planFindFirst.mockResolvedValue(livePlan(over));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ success: false, code });
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("a plan that lost the single-use race is a 409, never a second run", async () => {
    m.planFindFirst.mockResolvedValue(livePlan());
    m.planUpdateMany.mockResolvedValueOnce({ count: 0 });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions",
      headers: auth(),
      payload: { planId: "p1", idsHash: HASH },
    });
    expect(res.statusCode).toBe(409);
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("another user's plan is a 404, exactly like a missing one", async () => {
    m.planFindFirst.mockResolvedValue(null);
    const app = await buildApp();
    const confirm = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/theirs/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    const cancel = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/theirs/cancel",
      headers: auth(),
    });
    for (const res of [confirm, cancel]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ success: false, error: "Not found.", code: "NOT_FOUND" });
    }
    await app.close();
  });

  it("a big plan answers 202 RUNNING", async () => {
    m.planFindFirst.mockResolvedValue(livePlan());
    m.execute.mockResolvedValue({ ...DONE, status: "RUNNING", succeeded: 0 });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().data.status).toBe("RUNNING");
    await app.close();
  });
});

describe("plans are not lost to a refusal or a failure", () => {
  it("a spam plan is not consumed while the spam flag is off", async () => {
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "");
    m.planFindFirst.mockResolvedValue(livePlan({ action: "spam" }));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(404);
    expect(m.planUpdateMany).not.toHaveBeenCalled();
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("a run that never started releases the plan so it can be confirmed again", async () => {
    const { MailActionNotStartedError } = await import("../mail/mail-action-ledger.js");
    m.planFindFirst.mockResolvedValue(livePlan());
    m.execute.mockRejectedValueOnce(new MailActionNotStartedError(new Error("pooler dropped")));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(500);
    expect(m.planUpdateMany).toHaveBeenLastCalledWith({
      where: { id: "p1", userId: "user-1", consumedAt: expect.any(Date) },
      data: { consumedAt: null },
    });
    await app.close();
  });

  it("a run that failed after its batch was written keeps the plan used (no second run)", async () => {
    m.planFindFirst.mockResolvedValue(livePlan());
    m.execute.mockRejectedValueOnce(new Error("finish failed"));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(500);
    // The consume only: no release.
    expect(m.planUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.planUpdateMany.mock.calls[0]?.[0]).toMatchObject({
      data: { consumedAt: expect.any(Date) },
    });
    await app.close();
  });

  it("a big plan while another background batch runs is a 409 BATCH_RUNNING, and the plan is released", async () => {
    const { MailActionBusyError } = await import("../mail/mail-action-ledger.js");
    m.planFindFirst.mockResolvedValue(livePlan());
    m.execute.mockRejectedValueOnce(new MailActionBusyError());
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ success: false, code: "BATCH_RUNNING" });
    expect(m.planUpdateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { consumedAt: null } }),
    );
    await app.close();
  });

  it("runs a plan with the source it was made for and its starred rule", async () => {
    m.planFindFirst.mockResolvedValue(
      // A chat plan runs only through its own confirm (PR6): MAC stands for "not UI".
      livePlan({ source: "MAC", selector: { lanes: ["INFO"], includeStarred: true } }),
    );
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/api/email/actions/plans/p1/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(m.execute).toHaveBeenCalledWith(
      expect.objectContaining({ source: "MAC", planGuard: { includeStarred: true } }),
    );
    await app.close();
  });
});

describe("undo and the list", () => {
  it("undo answers the envelope; a foreign batch is 404; a refused undo is 409 with its code", async () => {
    const app = await buildApp();
    m.undo.mockResolvedValueOnce({ kind: "done", restored: 2, failed: [], late: 0 });
    const ok = await app.inject({
      method: "POST",
      url: "/api/email/actions/b1/undo",
      headers: auth(),
    });
    expect(ok.json()).toEqual({
      success: true,
      data: { batchId: "b1", restored: 2, failed: [], late: 0 },
    });
    expect(m.undo).toHaveBeenCalledWith("user-1", "b1", { allow: expect.any(Function) });

    m.undo.mockResolvedValueOnce({ kind: "not_found" });
    const missing = await app.inject({
      method: "POST",
      url: "/api/email/actions/b2/undo",
      headers: auth(),
    });
    expect(missing.statusCode).toBe(404);

    m.undo.mockResolvedValueOnce({ kind: "refused", code: "UNDO_EXPIRED" });
    const expired = await app.inject({
      method: "POST",
      url: "/api/email/actions/b3/undo",
      headers: auth(),
    });
    expect(expired.statusCode).toBe(409);
    expect(expired.json()).toMatchObject({ success: false, code: "UNDO_EXPIRED" });
    await app.close();
  });

  it("a big undo answers 202 and runs in the background", async () => {
    m.undo.mockResolvedValueOnce({ kind: "running" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/email/actions/b9/undo",
      headers: auth(),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ success: true, data: { batchId: "b9", status: "UNDOING" } });
    expect(m.undo).toHaveBeenCalledWith("user-1", "b9", { allow: expect.any(Function) });
    await app.close();
  });

  it("lists only the caller's batches and resumes a stalled one", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/actions", headers: auth() });
    expect(res.json()).toEqual({ success: true, data: { batches: [] } });
    expect(m.batchFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", source: { not: "AUTOMATION" } } }),
    );
    expect(m.resume).toHaveBeenCalledWith("user-1");
    expect(m.itemGroupBy).not.toHaveBeenCalled();
    await app.close();
  });

  it("counts each batch's mails a restore left behind, so a retry can say so", async () => {
    const at = new Date("2026-12-05T10:00:00.000Z");
    const row = (id: string, status: string) => ({
      id,
      action: "trash",
      source: "UI",
      status,
      requested: 3,
      succeeded: 3,
      failed: 0,
      undoExpiresAt: at,
      undoneAt: null,
      createdAt: at,
    });
    m.batchFindMany.mockResolvedValueOnce([row("b1", "PARTIAL"), row("b2", "DONE")] as never);
    m.itemGroupBy.mockResolvedValueOnce([{ batchId: "b1", _count: { _all: 2 } }] as never);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/actions", headers: auth() });
    const batches = res.json().data.batches;
    expect(
      batches.map((batch: { id: string; undoFailed: number }) => [batch.id, batch.undoFailed]),
    ).toEqual([
      ["b1", 2],
      ["b2", 0],
    ]);
    expect(m.itemGroupBy).toHaveBeenCalledWith({
      by: ["batchId"],
      where: { userId: "user-1", batchId: { in: ["b1", "b2"] }, status: "UNDO_FAILED" },
      _count: { _all: true },
    });
    await app.close();
  });
});
