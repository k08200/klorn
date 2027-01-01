/**
 * The trial of Pro never answers mail in the owner's name because of a yes from an
 * earlier Pro (billing/pro-trial-start.ts askAgainBeforeSending), against a real Postgres.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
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
vi.mock("../mail/email.js", async (original) => ({
  ...(await original<typeof import("../mail/email.js")>()),
  sendProLifecycleEmail: async () => "sent",
}));
const executeToolCall = vi.hoisted(() => vi.fn(async () => JSON.stringify({ success: true })));
vi.mock("../agentcore/tool-executor.js", async (original) => ({
  ...(await original<typeof import("../agentcore/tool-executor.js")>()),
  executeToolCall,
}));

import { AutoReplyConsentWithdrawnError } from "../agentcore/auto-reply-refusals.js";
import { sendAutoReplyViaFloor } from "../agentcore/auto-reply-send.js";
import { registerDevice, signToken } from "../auth.js";
import { TRIAL_USED } from "../billing/pro-trial.js";
import { startTrialOrReport, trialClaimKey } from "../billing/pro-trial-start.js";
import { prisma } from "../db.js";
import { checkAutoReplyRules } from "../mail/email-reply.js";
import { effectivePlan } from "../org/effective-tier.js";
import { automationRoutes } from "../routes/automations.js";
import { registerEmailRulesRoutes } from "../routes/email-rules.js";

const describePg = url ? describe : describe.skip;
const app = Fastify();
const users: string[] = [];
const SENDER = "mina@studio.example";

/** A Free account that had auto mode and an automatic reply rule on, and one incoming mail. */
async function oldAuto(data: Record<string, unknown> = {}) {
  const user = await prisma.user.create({
    data: { email: `${randomUUID()}@auto.example`, emailVerified: true, ...data },
  });
  users.push(user.id);
  await prisma.automationConfig.create({ data: { userId: user.id, attentionMode: "AUTO" } });
  const [rule] = await Promise.all([
    prisma.emailRule.create({
      data: {
        userId: user.id,
        name: "Thanks",
        conditions: { from: [SENDER] },
        actionType: "AUTO_REPLY",
        actionValue: "Thank you",
      },
    }),
    prisma.emailRule.create({
      data: {
        userId: user.id,
        name: "A draft for me",
        conditions: { from: ["someone@else.example"] },
        actionType: "DRAFT_REPLY",
        actionValue: "Hello",
      },
    }),
  ]);
  const mail = await prisma.emailMessage.create({
    data: {
      userId: user.id,
      gmailId: `m-${user.id}`,
      threadId: `t-${user.id}`,
      from: SENDER,
      to: user.email,
      subject: "Hello",
      receivedAt: new Date(),
    },
  });
  const token = signToken({ userId: user.id, email: user.email });
  await registerDevice(user.id, token, {});
  const change = async (path: string, payload: object) =>
    (
      await app.inject({
        method: "PATCH",
        url: path,
        headers: { authorization: `Bearer ${token}` },
        payload,
      })
    ).statusCode;
  /** What is switched on: [auto mode, the reply rule, rules in all]. */
  const on = async () => {
    const config = await prisma.automationConfig.findUniqueOrThrow({ where: { userId: user.id } });
    const rules = await prisma.emailRule.findMany({ where: { userId: user.id, isActive: true } });
    return [config.attentionMode, rules.some((r) => r.id === rule.id), rules.length];
  };
  const reply = () =>
    sendAutoReplyViaFloor(user.id, SENDER, "Re: Hello", "Thank you", mail.id, {
      kind: "rule",
      ruleId: rule.id,
    });
  const match = () => checkAutoReplyRules(user.id, { from: SENDER, subject: "Hello" });
  return { user, rule, change, on, reply, match };
}

describePg("the trial of Pro and an old yes to automatic replies", () => {
  beforeAll(async () => {
    await app.register(automationRoutes, { prefix: "/auto" });
    await app.register(registerEmailRulesRoutes, { prefix: "/mail" });
  });
  beforeEach(() => {
    vi.stubEnv("PRO_TRIAL_ENABLED", "true");
    executeToolCall.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await prisma.webhookEvent.deleteMany({
      where: { id: { in: users.map((id) => `trial-begun:${id}`) } },
    });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    await prisma.$disconnect();
  });

  it("switches both off as the trial begins, and nothing is sent", async () => {
    const me = await oldAuto();
    await startTrialOrReport(me.user);
    expect(await effectivePlan({ id: me.user.id, plan: "FREE" })).toBe("PRO");
    expect(await me.on()).toEqual(["BASIC", false, 1]);
    expect(await me.match()).toBeNull();
    await expect(me.reply()).rejects.toThrow(AutoReplyConsentWithdrawnError);
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it("works once the person switches it on again, and opening Klorn leaves it on", async () => {
    const me = await oldAuto();
    await startTrialOrReport(me.user);
    expect(await me.change("/auto", { attentionMode: "AUTO" })).toBe(200);
    expect(await me.change(`/mail/rules/${me.rule.id}`, { isActive: true })).toBe(200);
    await startTrialOrReport(await prisma.user.findUniqueOrThrow({ where: { id: me.user.id } }));
    await startTrialOrReport(me.user);
    expect(await me.on()).toEqual(["AUTO", true, 2]);
    expect(await me.match()).toMatchObject({ actionType: "AUTO_REPLY" });
    await me.reply();
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });

  it("leaves both as they were when no trial begins: paying, or had one before", async () => {
    const paying = await oldAuto({ plan: "PRO" });
    await startTrialOrReport(paying.user);
    expect(await paying.on()).toEqual(["AUTO", true, 2]);
    const again = await oldAuto();
    await prisma.trialClaim.create({ data: { key: trialClaimKey(again.user.email) } });
    expect(await startTrialOrReport(again.user)).toEqual(TRIAL_USED);
    expect(await again.on()).toEqual(["AUTO", true, 2]);
  });

  it("leaves both as they were when the start fails halfway", async () => {
    const me = await oldAuto();
    const fail = `auto_fail_${randomUUID().slice(0, 8)}`;
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION ${fail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'gone'; END $$`,
    );
    try {
      // The account is written last, after both were switched off.
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER ${fail} BEFORE UPDATE ON "User" FOR EACH ROW WHEN (OLD."id" = '${me.user.id}') EXECUTE FUNCTION ${fail}()`,
      );
      expect(await startTrialOrReport(me.user)).toBeNull();
      expect(await me.on()).toEqual(["AUTO", true, 2]);
    } finally {
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${fail}() CASCADE`);
    }
    await startTrialOrReport(me.user);
    expect(await me.on()).toEqual(["BASIC", false, 1]);
  });
});
