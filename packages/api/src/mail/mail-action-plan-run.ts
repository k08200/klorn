/**
 * Run a confirmed plan (docs/design/mail-cleanup-actions.md, PR2, design §3), for
 * every caller: POST /api/email/actions/plans/:id/confirm and, since PR5, the
 * combined "unsubscribe + archive existing" (mail/sender-unsubscribe.ts), whose one
 * user confirmation makes the plan and confirms it in the same request.
 *
 *   - The plan is consumed once (atomic); `canRun` is asked first (with the
 *     plan's source: the clean-up route leaves chat plans to the chat's confirm),
 *     so a refusal (its flag is off) never burns it.
 *   - It runs with the source it was made for, over its pinned ids, re-checked.
 *   - Nothing ran (busy, or it failed before its batch was written): the plan is
 *     given back, so the user can confirm it again. A failure after its batch
 *     exists keeps the plan used, so the same mails never run twice.
 */

import {
  type MailAction,
  MailActionBusyError,
  MailActionNotStartedError,
  type MailActionSource,
} from "./mail-action-ledger.js";
import { consumePlan, linkPlanBatch, releasePlan } from "./mail-action-plan.js";
import { type ExecuteResult, executeMailAction } from "./mail-actions.js";

export type PlanRun =
  | { ok: true; result: ExecuteResult }
  | {
      ok: false;
      code:
        | "NOT_FOUND"
        | "PLAN_USED"
        | "PLAN_CANCELLED"
        | "PLAN_EXPIRED"
        | "PLAN_MISMATCH"
        | "BATCH_RUNNING";
    };

export async function confirmPlan(
  userId: string,
  planId: string,
  idsHash: string,
  canRun: (action: MailAction, source: MailActionSource) => boolean,
): Promise<PlanRun> {
  const claim = await consumePlan(userId, planId, idsHash, canRun);
  if (!claim.ok) return { ok: false, code: claim.code };
  let result: ExecuteResult;
  try {
    result = await executeMailAction({
      userId,
      action: claim.action,
      source: claim.source,
      emailIds: claim.ids,
      explicit: false,
      planId,
      planGuard: { includeStarred: claim.includeStarred },
    });
  } catch (err) {
    if (err instanceof MailActionBusyError || err instanceof MailActionNotStartedError) {
      await releasePlan(userId, planId, claim.consumedAt);
    }
    if (err instanceof MailActionBusyError) return { ok: false, code: "BATCH_RUNNING" };
    throw err;
  }
  if (result.batchId) await linkPlanBatch(userId, planId, result.batchId);
  return { ok: true, result };
}
