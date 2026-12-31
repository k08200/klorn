/**
 * An account's own weekly AI limit (User.aiWeeklyLimitCents), read before the
 * plan's by cost-guard.ts while AI_WEEKLY_LIMIT_ENABLED is on.
 *
 * Every change goes through setAccountAiLimit, which writes its audit row in
 * the same transaction. Today a Klorn admin is the only caller (PATCH
 * /api/admin/users/:id). An organization owner limiting a member can call the
 * same function with actor kind "ORG_OWNER" once that is wanted; the caller
 * answers for who may do it.
 */

import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";

/** In US cents a week. Never 0: the cost gate reads 0 as "no limit". */
export const ACCOUNT_AI_LIMIT_MIN_CENTS = 1;
/** A typing slip must not open the account: $1,000 a week is far above any plan. */
export const ACCOUNT_AI_LIMIT_MAX_CENTS = 100_000;

export type AiLimitActorKind = "KLORN_ADMIN" | "ORG_OWNER";

export function isAccountAiLimit(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= ACCOUNT_AI_LIMIT_MIN_CENTS &&
    (value as number) <= ACCOUNT_AI_LIMIT_MAX_CENTS
  );
}

/**
 * Sets the account's limit, or removes it with null (the plan's applies again).
 * False when there is no such account. Setting what is already set writes nothing.
 */
export async function setAccountAiLimit(input: {
  userId: string;
  limitCents: number | null;
  actor: { userId: string; kind: AiLimitActorKind };
}): Promise<boolean> {
  const { userId, limitCents, actor } = input;
  if (limitCents !== null && !isAccountAiLimit(limitCents)) {
    throw new RangeError("account AI limit out of bounds");
  }
  return prisma.$transaction(async (tx) => {
    // Locked, so "from" is what this change replaces even when two run at once.
    const rows = await tx.$queryRaw<{ limit: number | null }[]>`
      SELECT "aiWeeklyLimitCents" AS "limit" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    if (rows.length !== 1) return false;
    const fromCents = rows[0].limit;
    if (fromCents === limitCents) return true;
    await tx.user.update({ where: { id: userId }, data: { aiWeeklyLimitCents: limitCents } });
    await tx.aiLimitAudit.create({
      data: {
        userId,
        actorUserId: actor.userId,
        actorKind: actor.kind,
        fromCents,
        toCents: limitCents,
      },
    });
    return true;
  }, INTERACTIVE_TX_OPTIONS);
}
