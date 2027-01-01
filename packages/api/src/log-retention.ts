/**
 * Operational-log retention sweep.
 *
 * Append-only log tables grow without bound (the decision/feedback
 * ledgers — DecisionLabel, FeedbackEvent — are deliberately NOT here: they
 * feed calibration and learned rules and must be kept). Today a DELETE is one
 * cheap statement; at hundreds of millions of rows the same cleanup becomes a
 * partitioning project, so the sweep ships now and runs from day one.
 *
 * Deletes are id-paged in bounded batches (mirroring pruneOldPushDeliveryLogs
 * in push-delivery.ts): a single unbounded `deleteMany` would take one huge
 * lock, and the first sweep after enabling the flag on a long-accumulated
 * table is exactly the worst case to run on the live dyno. Each table's
 * timestamp column is indexed (migration 20260714120000; mcpWriteAudit in
 * 20260929010000, mcpOAuthToken in 20261201020000) so the batch lookup
 * is an index range scan, not a seq scan.
 *
 * OFF by default per the flag doctrine — set LOG_RETENTION_ENABLED=true to
 * turn it on. When off, the scheduler reports itself disabled-by-design to
 * the heartbeat registry instead of going missing.
 */

import { prisma } from "./db.js";
import { track } from "./handover/running-work.js";
import { MAIL_ACTION_RETENTION_DAYS } from "./mail/mail-action-ledger.js";
import { MOVED_MESSAGE_RETENTION_DAYS } from "./mail/providers/imap-moved.js";
import { MAIL_TOTAL_EVENT, TOLD_TOTAL_KEEP_DAYS, VALUE_ASK_EVENT } from "./mail/told-totals.js";
import { captureDbFailure, logDbFailure } from "./report-db-failure.js";
import {
  markSchedulerDisabled,
  recordSchedulerTick,
  registerScheduler,
} from "./scheduler-heartbeat.js";
import { newWork } from "./work-context.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000; // let the server warm up first
const DELETE_BATCH_SIZE = 5000;
/** MCP write audit (A2a): a security/activity trail, not a learning input. */
export const MCP_WRITE_AUDIT_RETENTION_DAYS = 90;
/** Klorn Vault export audit rows (vault/vault-audit.ts): who exported, when, no content. */
export const DATA_EXPORT_AUDIT_RETENTION_DAYS = 90;
/** Rules DSL apply audit rows (mail/rules-dsl-store.ts): who applied, when, counts. */
export const RULE_CHANGE_AUDIT_RETENTION_DAYS = 90;
/** Who set an account's AI limit: a year, for a question that comes up at renewal. */
export const AI_LIMIT_AUDIT_RETENTION_DAYS = 365;
/**
 * MCP OAuth token digests, after they expire (step A7). A refresh already drops
 * its own grant's expired tokens (mcp-oauth/grants.ts); this clears what a
 * grant that stopped refreshing leaves behind.
 */
export const MCP_OAUTH_TOKEN_RETENTION_DAYS = 30;
/**
 * Bell rows the user cleared (Notification.clearedAt). "Clear all" keeps them,
 * read and out of the bell, only so the "already notified?" reads (7 days at
 * most, notify/urgent-dedup.ts NOTIFIED_LOOKBACK_MS) still see them; the next
 * clear deletes those past that window, and this deletes the rest of a user who
 * never clears again. The shortest window this sweep allows.
 */
export const CLEARED_NOTIFICATION_RETENTION_DAYS = 30;

/** Auto-tidy senders without an answer, after their last bulk mail. */
export const UNANSWERED_TIDY_SENDER_RETENTION_DAYS = 180;
export const KEPT_COUPON_RETENTION_DAYS = 365;
export const KEPT_BILL_RETENTION_DAYS = 30;

export interface LogRetentionPolicy {
  name: string;
  column: string;
  days: number;
  findExpiredIds: (cutoff: Date, take: number) => Promise<string[]>;
  deleteByIds: (ids: string[]) => Promise<{ count: number }>;
}

export const LOG_RETENTION_POLICIES: LogRetentionPolicy[] = [
  {
    // Agent action trail — debugging/UX surface, not a learning input.
    name: "agentLog",
    column: "createdAt",
    days: 90,
    findExpiredIds: (cutoff, take) =>
      prisma.agentLog
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.agentLog.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // SHADOW/SUGGEST/AUTO processing trail; soft-references emails by design.
    name: "emailProcessingLog",
    column: "processedAt",
    days: 90,
    findExpiredIds: (cutoff, take) =>
      prisma.emailProcessingLog
        .findMany({ where: { processedAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.emailProcessingLog.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Per-attempt push delivery receipts; stats windows are days, not months.
    name: "pushDeliveryLog",
    column: "createdAt",
    days: 90,
    findExpiredIds: (cutoff, take) =>
      prisma.pushDeliveryLog
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.pushDeliveryLog.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Rate-limit window rows — push-rate-limit.ts already prunes these per-user
    // on each attempt; this is the fleet-wide backstop for inactive users.
    name: "pushRingEvent",
    column: "createdAt",
    days: 30,
    findExpiredIds: (cutoff, take) =>
      prisma.pushRingEvent
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.pushRingEvent.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Webhook idempotency ledger — Stripe retries at most 72h; 90 days keeps
    // a generous dedup window while the table stays bounded.
    name: "webhookEvent",
    column: "processedAt",
    days: 90,
    findExpiredIds: (cutoff, take) =>
      prisma.webhookEvent
        .findMany({ where: { processedAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.webhookEvent.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Attention engine v3 shadow facts: verbatim mail quotes per item. Replay
    // and the disagreement report work on recent mail; 180 days bounds the
    // table and the quotes. Outcomes stay on DecisionLabel (not swept).
    name: "attentionFacts",
    column: "extractedAt",
    days: 180,
    findExpiredIds: (cutoff, take) =>
      prisma.attentionFacts
        .findMany({ where: { extractedAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.attentionFacts.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Ground-truth token accounting; kept longer for cost-drift analysis.
    name: "llmUsageLog",
    column: "createdAt",
    days: 180,
    findExpiredIds: (cutoff, take) =>
      prisma.llmUsageLog
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.llmUsageLog.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // What agents changed through API keys (step A2a). Bounded because refused
    // calls are audited too; createdAt is indexed for the range scan.
    name: "mcpWriteAudit",
    column: "createdAt",
    days: MCP_WRITE_AUDIT_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mcpWriteAudit
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.mcpWriteAudit.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // The user's data exports (Klorn Vault): format, outcome, counts. The
    // export cooldown only reads the last few minutes; createdAt is indexed.
    name: "dataExportAudit",
    column: "createdAt",
    days: DATA_EXPORT_AUDIT_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.dataExportAudit
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.dataExportAudit.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // The user's Rules DSL applies: counts and a text hash, no rule content.
    name: "ruleChangeAudit",
    column: "createdAt",
    days: RULE_CHANGE_AUDIT_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.ruleChangeAudit
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.ruleChangeAudit.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Who set an account's AI limit: ids and amounts only.
    name: "aiLimitAudit",
    column: "createdAt",
    days: AI_LIMIT_AUDIT_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.aiLimitAudit
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.aiLimitAudit.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Where trash/archive parked a Naver or iCloud message so undo can restore it
    // (step B2). Undo consumes a record; the rest expire with Trash's own window.
    // recordMove also sweeps its own account on every move, but an account that
    // stops moving would keep its records forever without this.
    name: "imapMovedMessage",
    column: "createdAt",
    days: MOVED_MESSAGE_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.imapMovedMessage
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.imapMovedMessage.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // The mail cleanup ledger (docs/design/mail-cleanup-actions.md): an item is
    // what the spam-lane suppression and undo read, both for 30 days. Each new
    // batch also sweeps its own user; this covers users who stopped acting.
    name: "mailActionItem",
    column: "createdAt",
    days: MAIL_ACTION_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mailActionItem
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.mailActionItem.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Auto-tidy's shadow rows (mail/auto-tidy.ts), as long as the ledger's.
    name: "mailTidyShadow",
    column: "createdAt",
    days: MAIL_ACTION_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mailTidyShadow
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.mailTidyShadow.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Senders auto-tidy sorted and the user never answered about, once they stop
    // writing (MailTidySender.lastMailAt). An answered row is the user's setting: it stays.
    name: "mailTidySender",
    column: "lastMailAt",
    days: UNANSWERED_TIDY_SENDER_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mailTidySender
        .findMany({
          where: { lastMailAt: { lt: cutoff }, choice: null },
          select: { id: true },
          take,
        })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) =>
      prisma.mailTidySender.deleteMany({ where: { id: { in: ids }, choice: null } }),
  },
  {
    // Higher bills, off Home after two weeks (mail/kept-bills.ts).
    name: "keptBill",
    column: "createdAt",
    days: KEPT_BILL_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.keptBill
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.keptBill.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Where a mail's total stands (mail/told-totals.ts), past the bills it is compared with.
    name: "analyticsEvent",
    column: "createdAt",
    days: TOLD_TOTAL_KEEP_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.analyticsEvent
        .findMany({
          where: {
            event: { in: [VALUE_ASK_EVENT, MAIL_TOTAL_EVENT] },
            createdAt: { lt: cutoff },
          },
          select: { id: true },
          take,
        })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.analyticsEvent.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Coupons kept from mail, a year on: not one that can still be used.
    name: "keptCoupon",
    column: "createdAt",
    days: KEPT_COUPON_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.keptCoupon
        .findMany({
          where: {
            createdAt: { lt: cutoff },
            OR: [
              { closedAt: { not: null } },
              { lastDay: null },
              { lastDay: { lt: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) } },
            ],
          },
          select: { id: true },
          take,
        })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.keptCoupon.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    name: "mailActionBatch",
    column: "createdAt",
    days: MAIL_ACTION_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mailActionBatch
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.mailActionBatch.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    name: "mailActionPlan",
    column: "createdAt",
    days: MAIL_ACTION_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mailActionPlan
        .findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.mailActionPlan.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // By expiry, not age: a live token is never touched. expiresAt is indexed.
    name: "mcpOAuthToken",
    column: "expiresAt",
    days: MCP_OAUTH_TOKEN_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.mcpOAuthToken
        .findMany({ where: { expiresAt: { lt: cutoff } }, select: { id: true }, take })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) => prisma.mcpOAuthToken.deleteMany({ where: { id: { in: ids } } }),
  },
  {
    // Cleared bell rows only (clearedAt set); a row still in the bell is never
    // touched here.
    name: "notification",
    column: "createdAt",
    days: CLEARED_NOTIFICATION_RETENTION_DAYS,
    findExpiredIds: (cutoff, take) =>
      prisma.notification
        .findMany({
          where: { createdAt: { lt: cutoff }, clearedAt: { not: null } },
          select: { id: true },
          take,
        })
        .then((rows) => rows.map((r) => r.id)),
    deleteByIds: (ids) =>
      prisma.notification.deleteMany({ where: { id: { in: ids }, clearedAt: { not: null } } }),
  },
];

export function isLogRetentionEnabled(): boolean {
  return process.env.LOG_RETENTION_ENABLED === "true" || process.env.LOG_RETENTION_ENABLED === "1";
}

export function retentionCutoff(days: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * Delete one table's expired rows in bounded id-paged batches. Returns the
 * total deleted. The find/delete pair loops until a page comes back empty,
 * so no single statement locks more than `batchSize` rows.
 */
async function sweepTable(
  policy: LogRetentionPolicy,
  now: Date,
  batchSize: number,
): Promise<number> {
  const cutoff = retentionCutoff(policy.days, now);
  let deleted = 0;
  for (;;) {
    const ids = await policy.findExpiredIds(cutoff, batchSize);
    if (ids.length === 0) break;
    const { count } = await policy.deleteByIds(ids);
    deleted += count;
    // A page smaller than the batch means we've reached the tail — stop before
    // an extra empty round-trip.
    if (ids.length < batchSize) break;
  }
  return deleted;
}

/**
 * Sweep every table past its window. Per-table isolation: one failing table
 * (lock timeout, transient outage) must not starve the others, so failures
 * are captured and reported as -1 instead of thrown.
 */
export async function runLogRetentionSweep(
  now: Date = new Date(),
  batchSize: number = DELETE_BATCH_SIZE,
): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const policy of LOG_RETENTION_POLICIES) {
    try {
      const deleted = await sweepTable(policy, now, batchSize);
      result[policy.name] = deleted;
      if (deleted > 0) {
        console.log(
          `[RETENTION] ${policy.name}: deleted ${deleted} rows older than ${policy.days}d`,
        );
      }
    } catch (err) {
      result[policy.name] = -1;
      logDbFailure("[RETENTION] sweep failed", err, {
        level: "error",
        ids: { table: policy.name },
      });
      captureDbFailure("[RETENTION] sweep failed", err, {
        tags: { scope: "log-retention" },
        extra: { table: policy.name },
      });
    }
  }
  return result;
}

let intervalId: ReturnType<typeof setInterval> | null = null;
let firstRunTimer: ReturnType<typeof setTimeout> | null = null;

export function startLogRetentionScheduler(): void {
  if (intervalId || firstRunTimer) return;

  if (!isLogRetentionEnabled()) {
    console.log("[RETENTION] Log retention disabled (set LOG_RETENTION_ENABLED=true to enable)");
    markSchedulerDisabled("log-retention");
    return;
  }

  console.log("[RETENTION] Log retention sweep started (every 6h)");
  registerScheduler("log-retention", SWEEP_INTERVAL_MS);

  firstRunTimer = setTimeout(
    newWork(() => {
      firstRunTimer = null;
      recordSchedulerTick("log-retention");
      track("log-retention", runLogRetentionSweep()).catch((err) =>
        captureDbFailure("[RETENTION] first sweep failed", err, {
          tags: { scope: "log-retention.first-sweep" },
        }),
      );
      intervalId = setInterval(
        newWork(() => {
          recordSchedulerTick("log-retention");
          track("log-retention", runLogRetentionSweep()).catch((err) =>
            captureDbFailure("[RETENTION] sweep failed", err, {
              tags: { scope: "log-retention.sweep" },
            }),
          );
        }),
        SWEEP_INTERVAL_MS,
      );
    }),
    FIRST_SWEEP_DELAY_MS,
  );
  firstRunTimer.unref?.();
}

export function stopLogRetentionScheduler(): void {
  if (firstRunTimer) {
    clearTimeout(firstRunTimer);
    firstRunTimer = null;
  }
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log("[RETENTION] Log retention sweep stopped");
  }
}
