/**
 * Confirm or cancel a chat plan (docs/design/mail-cleanup-actions.md, PR6): the
 * only way a chat proposal runs. Called by POST /api/chat/mail-plans/:id/confirm
 * (the web card, source CHAT) and by a Telegram `mpl:<id>:y` button (source
 * TELEGRAM), each with the caller's own user id.
 *
 *   - The plan is looked up by its id, the caller and the surface it was proposed
 *     on: another user's, the other surface's, a missing one, or one whose kind is
 *     closed to the user now (its flags) is NOT_FOUND, and nothing runs.
 *   - Single use, 15-minute expiry and the pinned hash are the plan service's
 *     (mail-action-plan.ts); a Telegram button carries no hash (64 bytes), so it
 *     confirms the plan's own pinned one.
 *   - Mail actions run through confirmPlan, never with explicit learning stamps.
 *   - A block re-checks the block refusals (and the 500 cap) before the plan is
 *     used; the block is written by the user's confirm, and its apply-to-existing
 *     moves only the mails the card pinned that the block still selects.
 *   - An unsubscribe runs the card's senders (≤20, one-click only) through the
 *     bulk path, with its caps.
 */

import { takeBulkTaste } from "../billing/bulk-taste.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { type ChatPlanSource, chatPlanKindOpen, isChatPlanKind } from "./chat-mail-plan.js";
import type { MailAction } from "./mail-action-ledger.js";
import {
  cancelPlan,
  isMailAction,
  type MailSelector,
  releasePlan,
  takePlan,
} from "./mail-action-plan.js";
import { confirmPlan } from "./mail-action-plan-run.js";
import type { ExecuteResult } from "./mail-actions.js";
import {
  BLOCK_REFUSAL_STATUS,
  BLOCK_REFUSAL_TEXT,
  isSenderBlockMode,
  isSenderBlockScope,
} from "./sender-block-match.js";
import {
  blockCapReached,
  blockValueFor,
  createSenderBlock,
  type ExistingOutcome,
  type SenderBlockWire,
} from "./sender-blocks.js";
import { bulkUnsubscribeSenders, MAX_BULK_SENDERS } from "./sender-unsubscribe-bulk.js";

export type ChatConfirmData =
  | { kind: MailAction; result: ExecuteResult }
  | { kind: "block"; block: SenderBlockWire; existing: ExistingOutcome | null }
  | { kind: "unsubscribe"; result: Awaited<ReturnType<typeof bulkUnsubscribeSenders>> };

export type ChatPlanRefusal = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 500;
  code: string;
  error: string;
};

export type ChatConfirmOutcome =
  | { ok: true; status: 200 | 202; data: ChatConfirmData }
  | ChatPlanRefusal;

const MESSAGES: Record<string, string> = {
  ...BLOCK_REFUSAL_TEXT,
  PLAN_USED: "This plan already ran.",
  PLAN_CANCELLED: "This plan was cancelled.",
  PLAN_EXPIRED: "This plan expired. Ask again.",
  PLAN_MISMATCH: "This plan changed. Review it again.",
  BATCH_RUNNING: "Another clean-up is still running.",
  UNSUBSCRIBE_FAILED: "Some unsubscribe requests may have gone out. Check Subscriptions.",
};

function refusal(code: string, status?: ChatPlanRefusal["status"]): ChatPlanRefusal {
  return {
    ok: false,
    status: status ?? (code === "NOT_FOUND" ? 404 : 409),
    code,
    error: MESSAGES[code] ?? "Request failed.",
  };
}

interface StoredPlan {
  action: string;
  idsHash: string;
  selector: MailSelector;
  count: number;
}

/** The caller's plan of this surface whose kind is open to them now, or null. */
async function findChatPlan(
  userId: string,
  planId: string,
  source: ChatPlanSource,
): Promise<StoredPlan | null> {
  const plan = await prisma.mailActionPlan.findFirst({
    where: { id: planId, userId, source },
    select: { action: true, idsHash: true, selector: true, count: true },
  });
  if (!plan || !isChatPlanKind(plan.action) || !chatPlanKindOpen(userId, plan.action)) return null;
  return { ...plan, selector: (plan.selector ?? {}) as MailSelector };
}

async function confirmMail(
  userId: string,
  planId: string,
  action: MailAction,
  idsHash: string,
  source: ChatPlanSource,
): Promise<ChatConfirmOutcome> {
  const run = await confirmPlan(
    userId,
    planId,
    idsHash,
    (kind, planSource) => planSource === source && chatPlanKindOpen(userId, kind),
  );
  if (!run.ok) return refusal(run.code);
  return {
    ok: true,
    status: run.result.status === "RUNNING" ? 202 : 200,
    data: { kind: action, result: run.result },
  };
}

async function confirmBlock(
  userId: string,
  planId: string,
  plan: StoredPlan,
  idsHash: string,
  source: ChatPlanSource,
): Promise<ChatConfirmOutcome> {
  const params = plan.selector.block;
  if (!params || !isSenderBlockScope(params.scope) || !isSenderBlockMode(params.mode)) {
    return refusal("NOT_FOUND");
  }
  // Every refusal before the plan is used: the user's addresses or the cap may
  // have changed since the card.
  const target = await blockValueFor(userId, params.scope, { value: params.value });
  if (!target.ok) return refusal(target.refused, BLOCK_REFUSAL_STATUS[target.refused]);
  if (await blockCapReached(userId, params.scope, target.value)) {
    return refusal("TOO_MANY_BLOCKS", BLOCK_REFUSAL_STATUS.TOO_MANY_BLOCKS);
  }
  const taken = await takePlan(
    userId,
    planId,
    idsHash,
    (p) => p.kind === "block" && p.source === source,
  );
  if (!taken.ok) return refusal(taken.code);
  let created: Awaited<ReturnType<typeof createSenderBlock>>;
  try {
    created = await createSenderBlock({
      userId,
      scope: params.scope,
      value: target.value,
      mode: params.mode,
      source,
      applyToExisting: params.applyToExisting,
      onlyIds: taken.ids,
    });
  } catch (err) {
    // Either the block's one-transaction write failed (nothing written) or its
    // apply-to-existing did after the write. The write is an upsert of the same
    // block, so the card can try again either way.
    await releasePlan(userId, planId, taken.consumedAt);
    throw err;
  }
  if (!created.ok) {
    await releasePlan(userId, planId, taken.consumedAt);
    return refusal(created.refused, BLOCK_REFUSAL_STATUS[created.refused]);
  }
  const running = created.existing !== null && created.existing.status === "RUNNING";
  return {
    ok: true,
    status: running ? 202 : 200,
    data: { kind: "block", block: created.block, existing: created.existing },
  };
}

async function confirmUnsubscribe(
  userId: string,
  planId: string,
  plan: StoredPlan,
  idsHash: string,
  source: ChatPlanSource,
): Promise<ChatConfirmOutcome> {
  if (!plan.selector.unsubscribe?.senders.length) return refusal("NOT_FOUND");
  const taken = await takePlan(
    userId,
    planId,
    idsHash,
    (p) => p.kind === "unsubscribe" && p.source === source,
  );
  if (!taken.ok) return refusal(taken.code);
  const params = taken.selector.unsubscribe;
  if (!params) return refusal("NOT_FOUND");
  // The POSTs cannot be taken back: from here the plan stays used, whatever happens.
  try {
    const result = await bulkUnsubscribeSenders(
      userId,
      params.senders.slice(0, MAX_BULK_SENDERS).map((ref) => ({
        sender: ref.sender,
        linkedInboxAccountId: ref.linkedInboxAccountId,
      })),
      { alsoArchive: params.alsoArchive, source },
    );
    return { ok: true, status: 200, data: { kind: "unsubscribe", result } };
  } catch (err) {
    // Some requests may already have gone out: answer that, never a clean retry.
    logDbFailure("[CHAT-MAIL] unsubscribe confirm failed", err, { level: "error" });
    captureDbFailure("[CHAT-MAIL] unsubscribe confirm failed", err, {
      tags: { scope: "chat-mail.unsubscribe" },
      extra: { userId },
    });
    return refusal("UNSUBSCRIBE_FAILED", 500);
  }
}

/** Run a chat plan the user confirmed. `idsHash` is the card's; null for a Telegram button. */
export async function confirmChatPlan(
  userId: string,
  planId: string,
  input: { source: ChatPlanSource; idsHash: string | null },
): Promise<ChatConfirmOutcome> {
  const plan = await findChatPlan(userId, planId, input.source);
  if (!plan) return refusal("NOT_FOUND");
  const idsHash = input.idsHash ?? plan.idsHash;
  if (plan.action === "block") return confirmBlock(userId, planId, plan, idsHash, input.source);
  const action = plan.action;
  const taste = await takeBulkTaste(
    userId,
    isMailAction(action)
      ? { mails: plan.count }
      : { senders: plan.selector.unsubscribe?.senders.length },
  );
  if (!taste.ok) return { ok: false, status: 403, code: taste.body.code, error: taste.body.error };
  const outcome = isMailAction(action)
    ? await confirmMail(userId, planId, action, idsHash, input.source)
    : await confirmUnsubscribe(userId, planId, plan, idsHash, input.source);
  if (!outcome.ok) await taste.giveBack();
  return outcome;
}

/** Cancel the caller's unused chat plan of this surface. */
export async function cancelChatPlan(
  userId: string,
  planId: string,
  source: ChatPlanSource,
): Promise<{ ok: true } | ChatPlanRefusal> {
  const plan = await findChatPlan(userId, planId, source);
  if (!plan) return refusal("NOT_FOUND");
  const result = await cancelPlan(userId, planId);
  return result.ok ? { ok: true } : refusal(result.code);
}
