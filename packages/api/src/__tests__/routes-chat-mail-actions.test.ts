/**
 * docs/design/mail-cleanup-actions.md, PR6 — POST /api/chat/mail-plans/:id/confirm
 * and /cancel, end to end through the plan service (only the mail action and
 * the database are fakes):
 *   - CHAT_MAIL_ACTIONS_ENABLED (or MAIL_CLEANUP_ENABLED) off: Fastify's default
 *     404, unauthenticated too; cohort mode lets only the cohort in;
 *   - another user's plan, or a Telegram plan, is a 404 like a missing one, and
 *     stays unused;
 *   - single use, 15-minute expiry and the pinned hash (409s);
 *   - free in every plan (decision 12): a Free user confirms, no entitlement check;
 *   - the URL carries a plan id only (never an address).
 */

import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

interface Plan {
  id: string;
  userId: string;
  action: string;
  source: string;
  idsHash: string;
  emailIds: string[];
  selector: Record<string, unknown>;
  expiresAt: Date;
  consumedAt: Date | null;
  cancelledAt: Date | null;
  batchId: string | null;
}

const m = vi.hoisted(() => ({
  plans: new Map<string, Plan>(),
  execute: vi.fn(),
  userPlan: "FREE",
}));

function matches(plan: Plan, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, want]) => {
    const have = (plan as unknown as Record<string, unknown>)[key];
    if (key === "expiresAt") return (have as Date) > ((want as { gt: Date }).gt ?? new Date(0));
    if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime();
    return have === want;
  });
}

vi.mock("../mail/mail-actions.js", () => ({
  executeMailAction: m.execute,
  resumeStaleBatches: vi.fn(),
}));
vi.mock("../db.js", () => {
  const prisma = {
    mailActionPlan: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const plan = m.plans.get(where.id as string);
        return plan && matches(plan, where) ? { ...plan } : null;
      }),
      updateMany: vi.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Partial<Plan> }) => {
          const plan = m.plans.get(where.id as string);
          if (!plan || !matches(plan, where)) return { count: 0 };
          m.plans.set(plan.id, { ...plan, ...data });
          return { count: 1 };
        },
      ),
    },
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        email: "t@example.com",
        role: "USER",
        plan: m.userPlan,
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
const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);
const DONE = { batchId: "b1", status: "DONE", requested: 2, succeeded: 2, failed: [] };

function seed(over: Partial<Plan> = {}): Plan {
  const plan: Plan = {
    id: PLAN_ID,
    userId: "user-1",
    action: "archive",
    source: "CHAT",
    idsHash: HASH,
    emailIds: ["e1", "e2"],
    selector: {},
    expiresAt: new Date(Date.now() + 10 * 60_000),
    consumedAt: null,
    cancelledAt: null,
    batchId: null,
    ...over,
  };
  m.plans.set(plan.id, plan);
  return plan;
}

async function buildApp() {
  const { chatMailActionRoutes } = await import("../routes/chat-mail-actions.js");
  const app = Fastify();
  await app.register(chatMailActionRoutes, { prefix: "/api/chat/mail-plans" });
  return app;
}

const confirm = (app: Awaited<ReturnType<typeof buildApp>>, idsHash = HASH, id = PLAN_ID) =>
  app.inject({
    method: "POST",
    url: `/api/chat/mail-plans/${id}/confirm`,
    headers: auth(),
    payload: { idsHash },
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.plans.clear();
  m.userPlan = "FREE";
  vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
  vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "true");
  m.execute.mockResolvedValue(DONE);
});
afterEach(() => vi.unstubAllEnvs());

describe("flags", () => {
  it.each([
    ["CHAT_MAIL_ACTIONS_ENABLED", `/api/chat/mail-plans/${PLAN_ID}/confirm`, { idsHash: HASH }],
    ["CHAT_MAIL_ACTIONS_ENABLED", `/api/chat/mail-plans/${PLAN_ID}/cancel`, undefined],
    ["MAIL_CLEANUP_ENABLED", `/api/chat/mail-plans/${PLAN_ID}/confirm`, { idsHash: HASH }],
  ] as const)("%s off: POST %s is the default 404, with or without auth", async (flag, url, payload) => {
    vi.stubEnv(flag, "");
    seed();
    const app = await buildApp();
    for (const headers of [{}, auth()]) {
      const res = await app.inject({ method: "POST", url, headers, payload });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        message: `Route POST:${url} not found`,
        error: "Not Found",
        statusCode: 404,
      });
    }
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.plans.get(PLAN_ID)?.consumedAt).toBeNull();
    await app.close();
  });

  it("cohort mode lets only the cohort in", async () => {
    vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    seed();
    const app = await buildApp();
    expect((await confirm(app)).statusCode).toBe(404);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-1");
    expect((await confirm(app)).statusCode).toBe(200);
    await app.close();
  });

  it("needs a session", async () => {
    seed();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/api/chat/mail-plans/${PLAN_ID}/confirm`,
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(401);
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("confirm", () => {
  it("runs the caller's chat plan once; a second confirm is PLAN_USED", async () => {
    seed();
    const app = await buildApp();
    const first = await confirm(app);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ success: true, data: { kind: "archive", result: DONE } });
    expect(m.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        action: "archive",
        source: "CHAT",
        emailIds: ["e1", "e2"],
        explicit: false,
      }),
    );
    const second = await confirm(app);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ success: false, code: "PLAN_USED" });
    expect(m.execute).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("another user's plan is a 404 like a missing one, and stays unused", async () => {
    seed({ userId: "user-2" });
    const app = await buildApp();
    const res = await confirm(app);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: "Not found.", code: "NOT_FOUND" });
    expect(m.plans.get(PLAN_ID)?.consumedAt).toBeNull();
    const missing = await confirm(app, HASH, "22222222-2222-4222-8222-222222222222");
    expect(missing.json()).toEqual(res.json());
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("a Telegram plan or a clean-up sheet's plan is not confirmable here", async () => {
    for (const source of ["TELEGRAM", "UI"]) {
      m.plans.clear();
      seed({ source });
      const app = await buildApp();
      expect((await confirm(app)).statusCode).toBe(404);
      await app.close();
    }
    expect(m.execute).not.toHaveBeenCalled();
  });

  it("expired after 15 minutes: PLAN_EXPIRED, nothing runs", async () => {
    seed({ expiresAt: new Date(Date.now() - 1000) });
    const app = await buildApp();
    const res = await confirm(app);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "PLAN_EXPIRED" });
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("a hash that is not the pinned one: PLAN_MISMATCH, the plan stays unused", async () => {
    seed();
    const app = await buildApp();
    const res = await confirm(app, "b".repeat(64));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "PLAN_MISMATCH" });
    expect(m.plans.get(PLAN_ID)?.consumedAt).toBeNull();
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("a background run answers 202", async () => {
    seed();
    m.execute.mockResolvedValueOnce({ ...DONE, status: "RUNNING" });
    const app = await buildApp();
    expect((await confirm(app)).statusCode).toBe(202);
    await app.close();
  });

  it("is free in every plan: a Free user confirms (decision 12)", async () => {
    m.userPlan = "FREE";
    seed();
    const app = await buildApp();
    expect((await confirm(app)).statusCode).toBe(200);
    const source = readFileSync(new URL("../routes/chat-mail-actions.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/requireEntitled|requireAppAccess|requirePro/);
    await app.close();
  });

  it("takes a plan id only: anything else in the path is a 400", async () => {
    seed();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/mail-plans/someone%40example.com/confirm",
      headers: auth(),
      payload: { idsHash: HASH },
    });
    expect(res.statusCode).toBe(400);
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("cancel", () => {
  it("cancels the caller's plan; a later confirm is PLAN_CANCELLED", async () => {
    seed();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/api/chat/mail-plans/${PLAN_ID}/cancel`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, data: { planId: PLAN_ID, cancelled: true } });
    const after = await confirm(app);
    expect(after.statusCode).toBe(409);
    expect(after.json()).toMatchObject({ code: "PLAN_CANCELLED" });
    expect(m.execute).not.toHaveBeenCalled();
    await app.close();
  });

  it("another user's plan: 404, not cancelled", async () => {
    seed({ userId: "user-2" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/api/chat/mail-plans/${PLAN_ID}/cancel`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(m.plans.get(PLAN_ID)?.cancelledAt).toBeNull();
    await app.close();
  });
});
