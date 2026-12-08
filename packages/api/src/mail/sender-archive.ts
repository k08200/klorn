/**
 * "Also archive existing mail" of an unsubscribe (docs/design/mail-cleanup-actions.md,
 * PR5, decision 5): the sender's mail Klorn holds, in the account the unsubscribe
 * acted in, archived through a PR2 plan — the same selector rules as
 * POST /api/email/actions/plan {selector: {from, account}} (starred mail kept, the
 * spam folder left alone, at most MAX_PLAN_IDS), made and confirmed in one go
 * because the user's one confirmation of the unsubscribe covered both. The archive
 * is an ordinary undoable batch in "recently cleaned".
 *
 * Several senders (the bulk unsubscribe) are one plan over the union of their
 * selections, so they are one batch and one undo, and a large union runs in the
 * background like any other clean-up.
 */

import type { SenderArchiveOutcome } from "@klorn/contract";
import type { MailActionSource } from "./mail-action-ledger.js";
import {
  createPlan,
  MAX_PLAN_IDS,
  type MailSelector,
  resolveSelector,
} from "./mail-action-plan.js";
import { confirmPlan } from "./mail-action-plan-run.js";

export interface SenderScope {
  /** Normalized sender address. */
  from: string;
  /** null = the primary account. */
  linkedInboxAccountId: string | null;
}

const accountOf = (scope: SenderScope) => scope.linkedInboxAccountId ?? "primary";

export const skippedArchive = (code: string): SenderArchiveOutcome => ({
  batchId: null,
  status: "SKIPPED",
  requested: 0,
  succeeded: 0,
  failed: 0,
  code,
});

const selectorOf = (scope: SenderScope): MailSelector => ({
  from: scope.from,
  account: accountOf(scope),
});

export type ArchiveCount =
  | { ok: true; ids: string[] }
  | { ok: false; code: "TOO_MANY" | "INVALID_SELECTOR" | "UNKNOWN_ACCOUNT" | string };

/** The ids "also archive" would move for these senders, each in its own account. */
export async function archivableIds(
  userId: string,
  scopes: readonly SenderScope[],
): Promise<ArchiveCount> {
  const ids = new Set<string>();
  for (const scope of scopes) {
    const resolved = await resolveSelector(userId, selectorOf(scope), "archive");
    if (!resolved.ok) return { ok: false, code: resolved.refused };
    for (const id of resolved.ids) ids.add(id);
    if (ids.size > MAX_PLAN_IDS) return { ok: false, code: "TOO_MANY" };
  }
  return { ok: true, ids: [...ids] };
}

/** Archive the senders' existing mail through one plan, confirmed now. */
export async function archiveSendersMail(
  userId: string,
  scopes: readonly SenderScope[],
  source: MailActionSource,
): Promise<SenderArchiveOutcome> {
  if (scopes.length === 0) return skippedArchive("NOTHING_TO_ARCHIVE");
  const counted = await archivableIds(userId, scopes);
  if (!counted.ok) return skippedArchive(counted.code);
  if (counted.ids.length === 0) return skippedArchive("NOTHING_TO_ARCHIVE");
  const selector: MailSelector =
    scopes.length === 1
      ? selectorOf(scopes[0])
      : { senders: scopes.map((scope) => ({ from: scope.from, account: accountOf(scope) })) };
  const plan = await createPlan({ userId, action: "archive", source, selector, ids: counted.ids });
  const run = await confirmPlan(userId, plan.planId, plan.idsHash, () => true);
  if (!run.ok) return skippedArchive(run.code);
  const { result } = run;
  return {
    batchId: result.batchId,
    status: result.status,
    requested: result.requested,
    succeeded: result.succeeded,
    failed: result.failed.length,
  };
}
