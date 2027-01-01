/**
 * Real-Postgres proof of the one trial of Pro (billing/pro-trial.ts): who gets it,
 * that it is once per account and per address, that it ends by itself, and the
 * one mail before the end. Mail sending is faked.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  return value;
});
const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string }[] }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/email.js", async (original) => ({
  ...(await original<typeof import("../mail/email.js")>()),
  sendProLifecycleEmail: async (to: string, body: { subject: string; text: string }) => {
    mail.sent.push({ to, ...body });
    return "sent";
  },
}));

import { billingPlanForUser, resetBillingPlanCache } from "../billing/billing-plan.js";
import { checkCostGate } from "../billing/cost-guard.js";
import { TRIAL_USED } from "../billing/pro-trial.js";
import { startTrialIfDue, startTrialOrReport } from "../billing/pro-trial-start.js";
import { sendTrialEndingReminders } from "../billing/trial-lifecycle.js";
import { PRO_TRIAL_DAYS, TRIAL_DAILY_COST_CAP_CENTS } from "../config.js";
import { prisma } from "../db.js";
import { effectivePlan, effectivePlans } from "../org/effective-tier.js";
import { effectivePlanCached } from "../org/seat-cache.js";

const describePg = url ? describe : describe.skip;
const DAY = 24 * 60 * 60 * 1000;
const RUN = randomUUID().slice(0, 8);
const created: string[] = [];

async function account(data: Record<string, unknown> = {}) {
  const user = await prisma.user.create({
    data: { email: `${randomUUID()}@trial.example`, emailVerified: true, ...data },
  });
  created.push(user.id);
  return user;
}
const stored = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id } })).proTrialEndsAt;

describePg("the trial of Pro", () => {
  beforeEach(() => {
    vi.stubEnv("PRO_TRIAL_ENABLED", "true");
    mail.sent = [];
    resetBillingPlanCache();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await prisma.webhookEvent.deleteMany({
      where: {
        id: { in: created.flatMap((id) => [`trial-ending:pro:${id}`, `trial-begun:${id}`]) },
      },
    });
    await prisma.user.deleteMany({ where: { id: { in: created } } });
    await prisma.$disconnect();
  });

  it("gives the free days of everything Pro has, and then the account is Free by itself", async () => {
    const user = await account();
    const now = new Date();
    const end = await startTrialIfDue(user, now);
    expect(end?.getTime()).toBe(now.getTime() + PRO_TRIAL_DAYS * DAY);
    const me = { id: user.id, plan: "FREE" };
    expect(await effectivePlan(me)).toBe("PRO");
    expect(await effectivePlanCached(me)).toBe("PRO");
    expect((await effectivePlans([me])).get(user.id)).toBe("PRO");
    expect(await billingPlanForUser(user.id)).toBe("PRO_TRIAL");
    expect(await checkCostGate(user.id)).toMatchObject({
      trialCapApplied: true,
      freeCapApplied: false,
      capCents: TRIAL_DAILY_COST_CAP_CENTS,
    });

    await prisma.user.update({
      where: { id: user.id },
      data: { proTrialEndsAt: new Date(Date.now() - 1) },
    });
    resetBillingPlanCache();
    expect(await effectivePlan(me)).toBe("FREE");
    expect((await effectivePlans([me])).get(user.id)).toBe("FREE");
    expect(await billingPlanForUser(user.id)).toBe("FREE");
    expect(await checkCostGate(user.id)).toMatchObject({ freeCapApplied: true });
  });

  it("starts once, also when two requests start it together", async () => {
    const user = await account();
    const now = new Date();
    const [a, b] = await Promise.all([startTrialIfDue(user, now), startTrialIfDue(user, now)]);
    expect(a).toEqual(b);
    expect(a?.getTime()).toBe(now.getTime() + PRO_TRIAL_DAYS * DAY);
    const later = new Date(now.getTime() + 30 * DAY);
    const again = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await startTrialIfDue(again, later)).toEqual(a);
  });

  it("gives an address one trial, whatever its spelling and after the account is deleted", async () => {
    const first = await account({ email: `ann.${RUN}@gmail.com` });
    expect((await startTrialIfDue(first))?.getTime()).toBeGreaterThan(Date.now());
    await prisma.user.delete({ where: { id: first.id } });
    for (const email of [`ann.${RUN}@gmail.com`, `a.nn${RUN}+again@googlemail.com`]) {
      const next = await account({ email });
      expect(await startTrialIfDue(next)).toEqual(TRIAL_USED);
      expect(await effectivePlan({ id: next.id, plan: "FREE" })).toBe("FREE");
    }
  });

  it("gives none to an unproven address, and a paying account none after it ends", async () => {
    const unproven = await account({ emailVerified: false });
    expect(await startTrialIfDue(unproven)).toBeNull();
    const paying = await account({ plan: "PRO" });
    await startTrialIfDue(paying);
    const ended = await prisma.user.update({ where: { id: paying.id }, data: { plan: "FREE" } });
    expect(await startTrialIfDue(ended)).toEqual(TRIAL_USED);
    expect(await effectivePlan({ id: paying.id, plan: "FREE" })).toBe("FREE");
  });

  it("starts for an existing account when it opens Klorn, never while it is away", async () => {
    const away = await account({ createdAt: new Date(Date.now() - 200 * DAY) });
    await sendTrialEndingReminders();
    expect(await stored(away.id)).toBeNull();
    const back = new Date(Date.now() + 40 * DAY);
    expect((await startTrialIfDue(away, back))?.getTime()).toBe(
      back.getTime() + PRO_TRIAL_DAYS * DAY,
    );
  });

  it("writes once that it has begun, with the end date and nothing to pay", async () => {
    const user = await account();
    const end = await startTrialOrReport(user);
    const again = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    await startTrialOrReport(again);
    await startTrialOrReport(user);
    await vi.waitFor(() => expect(mail.sent.filter((m) => m.to === user.email)).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 200));
    const sent = mail.sent.filter((m) => m.to === user.email);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain(String(end?.getUTCFullYear()));
    expect(sent[0].text).toContain("nothing is charged");
  });

  it("starts at the next opening after the database failed in the middle of a start", async () => {
    const user = await account();
    // The address is claimed first, then the account is written: fail between the two.
    const fail = `trial_fail_${RUN}`;
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION ${fail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'gone'; END $$`,
    );
    try {
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER ${fail} BEFORE UPDATE ON "User" FOR EACH ROW WHEN (OLD."id" = '${user.id}') EXECUTE FUNCTION ${fail}()`,
      );
      expect(await startTrialOrReport(user)).toBeNull();
      expect(await stored(user.id)).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${fail}() CASCADE`);
    }
    expect((await startTrialOrReport(user))?.getTime()).toBeGreaterThan(Date.now());
    expect(await effectivePlan({ id: user.id, plan: "FREE" })).toBe("PRO");
  });

  it("starts only where the flag is open", async () => {
    const mine = await account();
    const other = await account();
    vi.stubEnv("PRO_TRIAL_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", mine.id);
    expect(await startTrialIfDue(mine)).not.toBeNull();
    expect(await startTrialIfDue(other)).toBeNull();
  });

  it("does nothing, and stops a running one, while the flag is off", async () => {
    const user = await account();
    await startTrialIfDue(user);
    vi.stubEnv("PRO_TRIAL_ENABLED", "");
    expect(await effectivePlan({ id: user.id, plan: "FREE" })).toBe("FREE");
    const next = await account();
    expect(await startTrialIfDue(next)).toBeNull();
  });

  it("writes once before the end, that nothing is charged, and never to a paying account", async () => {
    const user = await account({ proTrialEndsAt: new Date(Date.now() + DAY) });
    const early = await account({ proTrialEndsAt: new Date(Date.now() + 5 * DAY) });
    const paying = await account({ plan: "PRO", proTrialEndsAt: new Date(Date.now() + DAY) });
    await sendTrialEndingReminders();
    await sendTrialEndingReminders();
    const to = (email: string) => mail.sent.filter((m) => m.to === email);
    expect(to(user.email)).toHaveLength(1);
    expect(to(user.email)[0].text).toContain("nothing is charged");
    expect(to(user.email)[0].text).not.toContain("$");
    expect(to(early.email)).toHaveLength(0);
    expect(to(paying.email)).toHaveLength(0);
  });
});
