/**
 * Auto-tidy's per-user switches (AutomationConfig). Each remembers when it was
 * turned on: mail that arrived before that is never moved. Every read is behind
 * MAIL_AUTO_TIDY_ENABLED, so a closed flag costs no query.
 */

import { isOnNewFree, newFreeAmong } from "../billing/plan-holder.js";
import { mailAutoTidyOpenTo, mailAutoTidyReach } from "../config.js";
import { prisma } from "../db.js";

export type TidyRule = "promotions" | "codes";
export interface TidySettings {
  promotions: boolean;
  codes: boolean;
}
export interface TidyState extends TidySettings {
  /** When repeated restores turned it off; null once the user turns a switch on again. */
  stoppedAt: Date | null;
}

const USERS_PER_SWEEP = 1000;

const SELECT = {
  autoTidyPromotions: true,
  autoTidyPromotionsAt: true,
  autoTidyCodes: true,
  autoTidyCodesAt: true,
  autoTidyStoppedAt: true,
} as const;

/** Users who turned this rule on and whose plan has it, with when. Empty, without a query, while the flag is off. */
export async function usersTidying(rule: TidyRule): Promise<{ userId: string; since: Date }[]> {
  const reach = mailAutoTidyReach();
  if (reach.kind === "none") return [];
  const rows = await prisma.automationConfig.findMany({
    where: {
      ...(rule === "promotions" ? { autoTidyPromotions: true } : { autoTidyCodes: true }),
      ...(reach.kind === "only" ? { userId: { in: reach.userIds } } : {}),
    },
    select: { userId: true, ...SELECT },
    orderBy: { userId: "asc" },
    take: USERS_PER_SWEEP,
  });
  const without = await newFreeAmong(rows.map((row) => row.userId));
  return rows.flatMap((row) => {
    if (without.has(row.userId)) return [];
    const since = rule === "promotions" ? row.autoTidyPromotionsAt : row.autoTidyCodesAt;
    // A switch with no start would reach mail from before it: leave that user alone.
    return since ? [{ userId: row.userId, since }] : [];
  });
}

export async function promotionTidyOn(userId: string): Promise<boolean> {
  if (!mailAutoTidyOpenTo(userId)) return false;
  return (await tidySettings(userId)).promotions && !(await isOnNewFree(userId));
}

export async function tidySettings(userId: string): Promise<TidyState> {
  const row = await prisma.automationConfig.findUnique({ where: { userId }, select: SELECT });
  return {
    promotions: row?.autoTidyPromotions ?? false,
    codes: row?.autoTidyCodes ?? false,
    stoppedAt: row?.autoTidyStoppedAt ?? null,
  };
}

/**
 * Whether to offer the code rule: only to someone who never had it on. A user who
 * turned it off, or whose restores stopped it, has answered.
 */
export async function codeTidyUntried(userId: string): Promise<boolean> {
  const row = await prisma.automationConfig.findUnique({ where: { userId }, select: SELECT });
  return !row || (!row.autoTidyCodes && !row.autoTidyCodesAt && !row.autoTidyStoppedAt);
}

/** Too many restores: both switches off until the user turns one on again. */
export async function stopTidying(userId: string, now: Date): Promise<void> {
  await prisma.automationConfig.updateMany({
    where: { userId },
    data: { autoTidyPromotions: false, autoTidyCodes: false, autoTidyStoppedAt: now },
  });
}

/** Set the given switches. Only a turn from off to on starts a new "since". */
export async function setTidySettings(
  userId: string,
  change: Partial<TidySettings>,
  now = new Date(),
): Promise<TidySettings> {
  const before = await tidySettings(userId);
  const { promotions, codes } = change;
  const data = {
    ...(promotions === undefined ? {} : { autoTidyPromotions: promotions }),
    ...(promotions && !before.promotions ? { autoTidyPromotionsAt: now } : {}),
    ...(codes === undefined ? {} : { autoTidyCodes: codes }),
    ...(codes && !before.codes ? { autoTidyCodesAt: now } : {}),
    ...(promotions || codes ? { autoTidyStoppedAt: null } : {}),
  };
  await prisma.automationConfig.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
  return { promotions: promotions ?? before.promotions, codes: codes ?? before.codes };
}
