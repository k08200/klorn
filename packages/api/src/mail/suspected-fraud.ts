/**
 * Mail Klorn suspects of fraud, for what must never be kept from it (coupons, gifts,
 * bills): a "gift" is what a scam mail offers. Three marks count, whichever switches
 * they come from: the lane policy's or the stored facts' phishing suspicion, the
 * judge's phishing floor, and the caution shown above an open mail (mail-caution.ts).
 *
 * The stored facts can come after the mail was kept, so the lists ask again when they
 * are read (fraudAmong): two look-ups by key, and none for an empty list.
 */

import { prisma } from "../db.js";
import { PHISHING_FLOOR_REASON } from "../judge/poc-judge.js";
import { mailCautionFor } from "./mail-caution.js";

const SUSPECT = "phishing_suspect";
type Loose = Record<string, unknown> | null | undefined;

const decidedSo = (decision: unknown): boolean => {
  const reasons = (decision as Loose)?.reasons;
  return (
    Array.isArray(reasons) &&
    reasons.some((reason: Loose) => (reason?.params as Loose)?.risk === SUSPECT)
  );
};
const readSo = (facts: unknown): boolean => {
  const risk = (facts as Loose)?.risk;
  return Array.isArray(risk) && risk.includes(SUSPECT);
};

/** Which of these mails were marked as suspected phishing. */
export async function fraudAmong(
  userId: string,
  emailIds: readonly string[],
): Promise<Set<string>> {
  if (emailIds.length === 0) return new Set();
  const where = { userId, source: "EMAIL" as const, sourceId: { in: [...emailIds] } };
  const [items, facts] = await Promise.all([
    prisma.attentionItem.findMany({
      where,
      select: { sourceId: true, tierReason: true, v3Decision: true },
    }),
    prisma.attentionFacts.findMany({ where, select: { sourceId: true, facts: true } }),
  ]);
  return new Set([
    ...items
      .filter((item) => item.tierReason === PHISHING_FLOOR_REASON || decidedSo(item.v3Decision))
      .map((item) => item.sourceId),
    ...facts.filter((row) => readSo(row.facts)).map((row) => row.sourceId),
  ]);
}

/** Whether nothing may be kept from this mail. */
export async function isSuspectedFraud(
  userId: string,
  mail: Parameters<typeof mailCautionFor>[1],
): Promise<boolean> {
  if ((await fraudAmong(userId, [mail.id])).size > 0) return true;
  return (await mailCautionFor(userId, mail)) !== null;
}
