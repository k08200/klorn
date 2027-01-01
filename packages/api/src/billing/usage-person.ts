/**
 * What each kind of account is told about its AI use, beside the bar (ai-share.ts).
 * People read different things most easily: Free, how many are left; the free days
 * of Pro, how long they last; a paid plan, how much of the week is left and what
 * used it; an own key, what it costs; a company seat, the common pot.
 */

import type { UsagePerson, UsageWork } from "@klorn/contract";
import { teamsOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { CURATED_MODELS, FREE_CHAT_MODEL } from "../llm/model-catalog.js";
import { estimateModelCostUsd } from "../llm/model-fallback.js";
import { effectivePlanOrOwn } from "../org/effective-tier.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { weekStart } from "./ai-week.js";
import { readWeekStanding } from "./cost-guard.js";
import { maxOnSaleTo } from "./max-price.js";
import { onNewFree } from "./plan-policy.js";
import { runningTrialEnd } from "./pro-trial.js";
import { teamPotUse } from "./team-cost-pool.js";
import { tastesThisWeek } from "./weekly-taste.js";

const MICRO_CENTS_PER_CENT = 10_000;
/**
 * The kind of work behind a ledger row's `feature`, which is the module that made
 * the call. The first match counts; usage-person.test.ts holds it against the `work`
 * every module names.
 */
const WORK_OF_FEATURE: ReadonlyArray<readonly [RegExp, UsageWork]> = [
  [/^routes\/email-attachments$/, "pictures"],
  [/^agentcore\/chat-engine$/, "chat"],
  [/^(agentcore\/|event-parse$)/, "agent"],
  [/^(judge\/|learning\/sender-trait)/, "sorting"],
  [/^mail\/(rule-compile|auto-tidy-topic|quote-request-model)/, "sorting"],
  [/^mail\/(email-reply|reply-draft-writer|unattended-reply)/, "drafts"],
  [/^(learning\/voice|routes\/(email-compose|email-repl|email-answers|automations))/, "drafts"],
  [/^(mail|pim|drive)\//, "summaries"],
];

export function workOfFeature(feature: string | null): UsageWork | null {
  if (!feature) return null;
  return WORK_OF_FEATURE.find(([pattern]) => pattern.test(feature))?.[1] ?? null;
}

const labelOf = (id: string) => CURATED_MODELS.find((m) => m.id === id)?.label ?? id;

/** Every catalogue price has one ratio of input to output, so any sample call ranks them. */
const priceOf = (model: string) => estimateModelCostUsd(model, 10_000, 1_000);

const PARTS_SHOWN = 3;

async function readMost(userId: string, now: Date): Promise<Pick<UsagePerson, "most" | "smaller">> {
  const rows = await prisma.llmUsageLog.groupBy({
    by: ["feature", "model"],
    where: { userId, ownedByUser: false, createdAt: { gte: weekStart(now) } },
    _sum: { costMicroCents: true },
  });
  const all = rows.reduce((sum, row) => sum + (row._sum.costMicroCents ?? 0), 0);
  const parts = new Map<string, { work: UsageWork; model: string; cost: number }>();
  for (const { feature, model, _sum } of rows) {
    const work = workOfFeature(feature);
    if (!work) continue;
    const key = `${work} ${model}`;
    const cost = (parts.get(key)?.cost ?? 0) + (_sum.costMicroCents ?? 0);
    parts.set(key, { work, model, cost });
  }
  const most = [...parts.values()]
    .filter((part) => part.cost > 0)
    .sort((x, y) => y.cost - x.cost)
    .slice(0, PARTS_SHOWN);
  const top = most[0];
  // Pictures have no choice of model.
  const dear =
    top !== undefined && top.work !== "pictures" && priceOf(top.model) > priceOf(FREE_CHAT_MODEL);
  return {
    most: most.map(({ work, model, cost }) => ({
      work,
      model: labelOf(model),
      percent: Math.max(1, Math.round((cost / all) * 100)),
    })),
    smaller: dear ? labelOf(FREE_CHAT_MODEL) : null,
  };
}

async function readOwnKeyMonthCents(userId: string, now: Date): Promise<number> {
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const sum = await prisma.llmUsageLog.aggregate({
    where: { userId, ownedByUser: true, createdAt: { gte: month } },
    _sum: { costMicroCents: true },
  });
  return Math.round((sum._sum.costMicroCents ?? 0) / MICRO_CENTS_PER_CENT);
}

/** Null when it could not be read: the bar alone is shown then. */
export async function readUsagePerson(
  userId: string,
  ownKey: boolean,
  now: Date = new Date(),
): Promise<UsagePerson | null> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, plan: true, role: true, proTrialEndsAt: true },
    });
    const standing = await readWeekStanding(userId, now);
    if (!user || !standing) return null;
    const plan = await effectivePlanOrOwn({ id: userId, plan: user.plan });
    // effective-tier: resolved
    const free = onNewFree({ userId, plan, role: user.role });
    const trialEnd = plan === "PRO" ? runningTrialEnd(user, now) : null;
    const pot =
      plan === "TEAM" && teamsOpenTo(userId)
        ? await teamPotUse(userId, standing.usedCents, now)
        : null;
    return {
      who: free ? "free" : trialEnd ? "trial" : pot ? "seat" : "paid",
      plan,
      trialEndsAt: trialEnd?.toISOString() ?? null,
      tastes: free ? await tastesThisWeek(userId, now) : null,
      ...(free || ownKey ? { most: [], smaller: null } : await readMost(userId, now)),
      ownKeyMonthCents: ownKey ? await readOwnKeyMonthCents(userId, now) : null,
      pot,
      maxOnSale: maxOnSaleTo(userId),
    };
  } catch (err) {
    logDbFailure("[usage] what the account is told about its use was not read", err, {
      ids: { userId },
    });
    captureDbFailure("[usage] what the account is told about its use was not read", err, {
      tags: { scope: "usage.person" },
      extra: { userId },
    });
    return null;
  }
}
