/**
 * The day after the free days of Pro, for somebody in the middle of something
 * Pro, against a real Postgres: nothing is deleted, nothing unattended is sent,
 * and what they wrote can still be sent.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  return value;
});
vi.mock("../sentry.js", async (original) => ({
  ...(await original<typeof import("../sentry.js")>()),
  captureError: vi.fn(),
}));

import { resolveAgentEligibility } from "../agentcore/agent-eligibility.js";
import { autoSendStatus } from "../agentcore/auto-send-status.js";
import { registerDevice, requireAuth, signToken } from "../auth.js";
import { requireEntitled, requireOwnSend } from "../billing/entitlement-guard.js";
import { scopeLinkedInboxes } from "../billing/mail-sync-scope.js";
import { planHasFeature } from "../billing/stripe.js";
import { prisma } from "../db.js";
import { effectivePlan } from "../org/effective-tier.js";
import { chatRoutes } from "../routes/chat-pending-actions.js";

const describePg = url ? describe : describe.skip;
const app = Fastify();
const users: string[] = [];

async function onTrial() {
  const user = await prisma.user.create({
    data: {
      email: `${randomUUID()}@trial-end.example`,
      emailVerified: true,
      proTrialEndsAt: new Date(Date.now() + 60 * 60_000),
    },
  });
  users.push(user.id);
  const token = signToken({ userId: user.id, email: user.email });
  await registerDevice(user.id, token, {});
  const plan = () => effectivePlan({ id: user.id, plan: "FREE" });
  const end = () =>
    prisma.user.update({
      where: { id: user.id },
      data: { proTrialEndsAt: new Date(Date.now() - 1) },
    });
  const post = async (path: string) =>
    (await app.inject({ method: "POST", url: path, headers: { authorization: `Bearer ${token}` } }))
      .statusCode;
  return { id: user.id, plan, end, post };
}

describePg("the day after the free days", () => {
  beforeAll(async () => {
    app.post("/ai-draft", { preHandler: [requireAuth, requireEntitled] }, async () => ({}));
    app.post("/send", { preHandler: [requireAuth, requireOwnSend] }, async () => ({}));
    await app.register(chatRoutes, { prefix: "/chat" });
  });
  beforeEach(() => {
    vi.stubEnv("PRO_TRIAL_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    await prisma.$disconnect();
  });

  it("writes no new AI draft; an open one is sent like their own mail where Free may send", async () => {
    const me = await onTrial();
    expect([await me.post("/ai-draft"), await me.post("/send")]).toEqual([200, 200]);
    await me.end();
    vi.stubEnv("FREE_OWN_SEND_ENABLED", "true");
    expect([await me.post("/ai-draft"), await me.post("/send")]).toEqual([403, 200]);
    vi.stubEnv("FREE_OWN_SEND_ENABLED", "false");
    expect(await me.post("/send")).toBe(403);
  });

  it("keeps a proposal that waits for approval, and runs it only with Pro", async () => {
    const me = await onTrial();
    const conversation = await prisma.conversation.create({ data: { userId: me.id } });
    const message = await prisma.message.create({
      data: { conversationId: conversation.id, role: "ASSISTANT", content: "May I?" },
    });
    const action = await prisma.pendingAction.create({
      data: {
        conversationId: conversation.id,
        messageId: message.id,
        userId: me.id,
        toolName: "send_email",
        toolArgs: { to: "a@b.example", subject: "s", body: "b" },
      },
    });
    await me.end();
    expect(await me.post(`/chat/pending-actions/${action.id}/approve`)).toBe(403);
    expect(
      await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } }),
    ).toMatchObject({ status: "PENDING", toolArgs: { body: "b" } });
  });

  it("sends no automatic reply any more and keeps the person's setting", async () => {
    const me = await onTrial();
    await prisma.automationConfig.create({ data: { userId: me.id, attentionMode: "AUTO" } });
    expect(await autoSendStatus(me.id)).not.toBe("plan");
    await me.end();
    expect(await autoSendStatus(me.id)).toBe("plan");
    // What the scheduler asks before both of its reply sweeps.
    expect(planHasFeature(await me.plan(), "email_auto_reply")).toBe(false);
    expect(
      (await prisma.automationConfig.findUniqueOrThrow({ where: { userId: me.id } })).attentionMode,
    ).toBe("AUTO");
  });

  it("lets a run of the agent finish, and the next one runs as on Free", async () => {
    // One run asks for the plan once, at its start.
    const run = readFileSync(resolve(__dirname, "../agentcore/autonomous-agent.ts"), "utf8");
    expect(run.match(/await effectivePlan\(/g)).toHaveLength(1);
    const me = await onTrial();
    await me.end();
    const plan = await me.plan();
    expect(
      resolveAgentEligibility({
        autonomousAgent: true,
        agentMode: "AUTO",
        plan,
        optIn: "explicit",
      }),
    ).toEqual({ ok: true, mode: "AUTO" });
    for (const feature of ["email_write", "calendar_write", "web_search"] as const) {
      expect(planHasFeature(plan, feature)).toBe(false);
    }
  });

  it("keeps a second Google mailbox connected, and fetches only the first", async () => {
    const me = await onTrial();
    for (const n of [1, 2]) {
      await prisma.linkedInboxAccount.create({
        data: {
          userId: me.id,
          provider: "GOOGLE",
          email: `${n}-${me.id}@trial-end.example`,
          accessToken: "made-up",
          createdAt: new Date(Date.UTC(2026, 11, n)),
        },
      });
    }
    const all = () =>
      prisma.linkedInboxAccount.findMany({
        where: { userId: me.id },
        orderBy: { createdAt: "asc" },
      });
    const fetched = async () =>
      (await scopeLinkedInboxes(me.id, await me.plan(), "USER", await all())).length;
    expect(await fetched()).toBe(2);
    await me.end();
    expect(await fetched()).toBe(1);
    expect(await all()).toHaveLength(2);
  });
});
