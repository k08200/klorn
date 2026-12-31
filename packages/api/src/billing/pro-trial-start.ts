/**
 * Starts the trial of Pro (pro-trial.ts): at the first /me after sign-up, and by
 * an hourly sweep for the Free accounts that exist when PLANS_V2_ENABLED opens.
 *
 * Once per account, and once per address: the address, brought to one spelling,
 * is kept as a keyed hash in TrialClaim, which outlives the account. Deleting an
 * account and signing up again, or adding dots or "+something" to a Gmail
 * address, gives no second trial. An address nobody proved to own gets none
 * until it is confirmed.
 */

import { createHmac } from "node:crypto";
import { resolveEffectiveJwtSecret } from "../auth.js";
import { PRO_TRIAL_DAYS, plansV2Live, plansV2OpenTo } from "../config.js";
import { prisma } from "../db.js";
import { withSystem } from "../db-tenant.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { TRIAL_USED } from "./pro-trial.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = 200;

const CLAIM_KEY = createHmac("sha256", resolveEffectiveJwtSecret())
  .update("pro-trial-claim-v1")
  .digest();

/** One mailbox, one spelling: lower case, no "+tag", and for Gmail no dots. */
export function trialAddress(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at < 1) return lower;
  const domain = lower.slice(at + 1);
  const [name] = lower.slice(0, at).split("+");
  const local = name || lower.slice(0, at);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return `${local}@${domain}`;
  return `${local.replaceAll(".", "")}@gmail.com`;
}

export function trialClaimKey(email: string): string {
  return createHmac("sha256", CLAIM_KEY).update(trialAddress(email)).digest("hex");
}

export interface TrialCandidate {
  id: string;
  email: string;
  plan: string;
  role: string;
  emailVerified: boolean;
  proTrialEndsAt: Date | null;
}

function due(user: TrialCandidate): boolean {
  return (
    user.proTrialEndsAt === null &&
    PRO_TRIAL_DAYS > 0 &&
    plansV2OpenTo(user.id) &&
    user.role !== "ADMIN" &&
    user.emailVerified
  );
}

/**
 * Start the trial if the account never had one. Answers the value now stored in
 * proTrialEndsAt. A paying account is marked as having used it, so that ending a
 * subscription never begins a trial.
 */
export async function startTrialIfDue(
  user: TrialCandidate,
  now = new Date(),
): Promise<Date | null> {
  if (!due(user)) return user.proTrialEndsAt;
  if (user.plan !== "FREE") return store(user, TRIAL_USED);
  const ends = new Date(now.getTime() + PRO_TRIAL_DAYS * DAY_MS);
  return withSystem(async (tx) => {
    // The row lock makes two starts of one account wait for each other: without
    // it the second would find the address claimed and answer "used".
    const [row] = await tx.$queryRaw<{ proTrialEndsAt: Date | null; plan: string }[]>`
      SELECT "proTrialEndsAt", "plan"::text AS "plan" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
    if (!row || row.proTrialEndsAt !== null) return row?.proTrialEndsAt ?? null;
    if (row.plan !== "FREE") return null;
    const { count } = await tx.trialClaim.createMany({
      data: [{ key: trialClaimKey(user.email) }],
      skipDuplicates: true,
    });
    const value = count === 1 ? ends : TRIAL_USED;
    await tx.user.update({ where: { id: user.id }, data: { proTrialEndsAt: value } });
    return value;
  });
}

async function store(user: TrialCandidate, value: Date): Promise<Date> {
  await prisma.user.updateMany({
    where: { id: user.id, proTrialEndsAt: null },
    data: { proTrialEndsAt: value },
  });
  return value;
}

/** startTrialIfDue for /me: a failure is reported and the account shows as it is. */
export async function startTrialOrReport(user: TrialCandidate): Promise<Date | null> {
  try {
    return await startTrialIfDue(user);
  } catch (err) {
    logDbFailure("[BILLING] trial start failed", err, { ids: { userId: user.id } });
    captureDbFailure("[BILLING] trial start failed", err, {
      tags: { scope: "billing.trial-start" },
      extra: { userId: user.id },
    });
    return user.proTrialEndsAt;
  }
}

/** Every account that never had the trial. Answers how many began one. */
export async function startDueTrials(now = new Date()): Promise<number> {
  if (!plansV2Live() || PRO_TRIAL_DAYS <= 0) return 0;
  let started = 0;
  let after = "";
  for (;;) {
    const page = await prisma.user.findMany({
      where: {
        id: { gt: after },
        proTrialEndsAt: null,
        emailVerified: true,
        role: { not: "ADMIN" },
      },
      select: {
        id: true,
        email: true,
        plan: true,
        role: true,
        emailVerified: true,
        proTrialEndsAt: true,
      },
      orderBy: { id: "asc" },
      take: PAGE,
    });
    for (const user of page) {
      const ends = await startTrialOrReport(user);
      if (ends && ends > now) started += 1;
    }
    if (page.length < PAGE) return started;
    after = page[page.length - 1].id;
  }
}
