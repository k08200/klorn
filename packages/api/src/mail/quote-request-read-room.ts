/**
 * Whether a model read of quote requests (quote-request-model-queue.ts) may
 * spend money now. Mail sorting and the reads share the user's daily cost cap
 * and the global one, so a read is let through only while the sorting calls the
 * user can still make today would all be paid for after it. Klorn's price for a
 * call that has not run is its pre-bill (billing/llm-usage.ts), so that is what
 * is kept free.
 *
 * On the free tier's cap (10¢) that leaves no reads while the daily count
 * still allows 200 sorting calls: their pre-bills alone come to 10¢.
 */

import { checkCostGate, checkGlobalCostGate } from "../billing/cost-guard.js";
import { estimatePrebillCents } from "../billing/llm-usage.js";
import { judgeCallsLeft } from "../billing/quota-limiter.js";
import { JUDGE_MODEL } from "../llm/openai.js";
import type { ProviderCredentials } from "../providers/index.js";
import { modelReadModel } from "./quote-request-model-read.js";

/** Share of the global daily ceiling the reads leave alone. It has no slice for sorting. */
const GLOBAL_SHARE_KEPT = 0.1;

let escalationNoticeDay = "";
/** Once a day per process: with a dear escalation model the reads stop, and nothing else says so. */
function noteEscalationHoldsReads(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (escalationNoticeDay === today) return;
  escalationNoticeDay = today;
  console.warn(
    "[quote-request-read] held back: JUDGE_ESCALATION_MODEL's price is kept free for mail sorting",
  );
}

/** True when a read leaves the money for the rest of the day's sorting untouched. */
export async function moneyForRead(
  userId: string,
  credentials: ProviderCredentials,
  model = modelReadModel(),
): Promise<boolean> {
  const [mine, all] = await Promise.all([checkCostGate(userId), checkGlobalCostGate()]);
  // On a working key of the user's own, neither sorting nor a read is charged to
  // a cap. A charge today means calls fell through to Klorn's key.
  const ownKey = Boolean(credentials.anthropicApiKey || credentials.geminiApiKey);
  if (ownKey && mine.allowed && mine.usedCents === 0) return true;
  if (!mine.allowed || !all.allowed) return false;
  if (all.capCents > 0 && all.remainingCents < all.capCents * GLOBAL_SHARE_KEPT) return false;
  // A judge call may be the escalation model's (judge/poc-judge.ts), which costs more.
  const escalation = process.env.JUDGE_ESCALATION_MODEL?.trim();
  const judgeCents = estimatePrebillCents(JUDGE_MODEL);
  const calls = judgeCallsLeft(userId);
  const leaves = (cents: number) =>
    mine.remainingCents >= calls * cents + estimatePrebillCents(model);
  if (leaves(Math.max(judgeCents, escalation ? estimatePrebillCents(escalation) : 0))) return true;
  if (leaves(judgeCents)) noteEscalationHoldsReads();
  return false;
}
