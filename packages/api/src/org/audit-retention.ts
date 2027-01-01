/**
 * Organization audit log retention (Klorn Teams launch feature 7; window and
 * reasoning in docs/design/team-mode-v3.md "Audit log retention").
 *
 * OrgAuditEvent rows (admin actions, cross-member free/busy reads) are kept
 * for ORG_AUDIT_RETENTION_DAYS and then deleted: once a day, by whichever
 * instance holds the "org-audit-retention" scheduler lease, in id-paged
 * batches so no statement locks more than a batch, and at most
 * MAX_BATCHES_PER_RUN batches a run so a first sweep over a long backlog
 * never holds the lease for long (the rest goes the next day, and the backlog
 * is reported).
 *
 * Not behind TEAMS_ENABLED: retention is a promise about rows that exist, and
 * rows written while Teams was open must still age out if the flag is turned
 * off. With no organizations the table is empty and a run is one indexed
 * query a day. Teams v1 shipped on 2026-11-14, so no row can reach the window
 * before 2027-12-19. ORG_AUDIT_RETENTION_DISABLED=true pauses it (a legal hold
 * or a billing dispute that needs older rows); the scheduler then reports
 * itself disabled-by-design to the heartbeat registry.
 *
 * Reads and deletes run in the system scope (withSystem): OrgAuditEvent has
 * only the bypass policy, so once RLS binds a tenant-scoped sweep would see no
 * rows and report a clean run while deleting nothing.
 */

import { withSystem } from "../db-tenant.js";
import { track } from "../handover/running-work.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  markSchedulerDisabled,
  recordSchedulerTick,
  registerScheduler,
} from "../scheduler-heartbeat.js";
import { createSchedulerLease, type SchedulerLease } from "../scheduler-lease.js";
import { captureError } from "../sentry.js";
import { newWork } from "../work-context.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 400 days: a full annual billing cycle plus ~35 days for disputes and a year-on-year look. */
export const ORG_AUDIT_RETENTION_DAYS = 400;
export const ORG_AUDIT_PURGE_BATCH = 1000;
const MAX_BATCHES_PER_RUN = 50;
export const ORG_AUDIT_PURGE_INTERVAL_MS = DAY_MS;
const FIRST_RUN_DELAY_MS = 10 * 60 * 1000;
const SCHEDULER = "org-audit-retention";
/**
 * Rows this far past the cutoff mean the sweep is not running: a refused lease
 * every day, a crash, or a forgotten pause on another instance. Checked from
 * the database on every refused run, so it survives restarts (an in-process
 * streak would reset on each deploy, and the lease's own skip alert is
 * in-memory too).
 */
const OVERDUE_GRACE_MS = 2 * DAY_MS;

export function isOrgAuditRetentionDisabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.ORG_AUDIT_RETENTION_DISABLED ?? "").trim().toLowerCase(),
  );
}

export function orgAuditCutoff(now: Date): Date {
  return new Date(now.getTime() - ORG_AUDIT_RETENTION_DAYS * DAY_MS);
}

export interface PurgeResult {
  deleted: number;
  /** False when the run stopped at MAX_BATCHES_PER_RUN with rows still expired. */
  complete: boolean;
}

/**
 * Delete audit rows strictly older than the cutoff, oldest first, in bounded
 * pages. The delete re-checks the cutoff, so an id can never take a row that
 * is inside the window. Throws on a database error (the tick reports it).
 */
export async function purgeExpiredOrgAuditEvents(
  now: Date = new Date(),
  opts: { batchSize?: number; maxBatches?: number } = {},
): Promise<PurgeResult> {
  const batchSize = opts.batchSize ?? ORG_AUDIT_PURGE_BATCH;
  const maxBatches = opts.maxBatches ?? MAX_BATCHES_PER_RUN;
  const cutoff = orgAuditCutoff(now);
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    endIfStopping();
    const page = await purgePage(cutoff, batchSize);
    deleted += page.deleted;
    if (page.found < batchSize) return { deleted, complete: true };
  }
  return { deleted, complete: false };
}

/** One page, in its own short system-scope transaction. */
function purgePage(cutoff: Date, batchSize: number): Promise<{ found: number; deleted: number }> {
  return withSystem(async (tx) => {
    const rows = await tx.orgAuditEvent.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: batchSize,
    });
    if (rows.length === 0) return { found: 0, deleted: 0 };
    const { count } = await tx.orgAuditEvent.deleteMany({
      where: { id: { in: rows.map((row) => row.id) }, createdAt: { lt: cutoff } },
    });
    return { found: rows.length, deleted: count };
  });
}

export interface RetentionTickDeps {
  lease: Pick<SchedulerLease, "runExclusive">;
  purge: (now: Date) => Promise<PurgeResult>;
  now: () => Date;
  /** Rows older than the cutoff by more than the grace: the sweep is overdue. */
  overdue: (now: Date) => Promise<number>;
}

let defaultLease: SchedulerLease | null = null;

/** Count audit rows past the window by more than OVERDUE_GRACE_MS. */
export function countOverdueOrgAuditEvents(now: Date): Promise<number> {
  const overdueBefore = new Date(orgAuditCutoff(now).getTime() - OVERDUE_GRACE_MS);
  return withSystem((tx) =>
    tx.orgAuditEvent.count({ where: { createdAt: { lt: overdueBefore } } }),
  );
}

function defaults(): RetentionTickDeps {
  defaultLease ??= createSchedulerLease({ name: SCHEDULER, logPrefix: "[ORG-AUDIT]" });
  return {
    lease: defaultLease,
    purge: (now) => purgeExpiredOrgAuditEvents(now),
    now: () => new Date(),
    overdue: countOverdueOrgAuditEvents,
  };
}

function reportRun(done: PurgeResult | undefined): void {
  if (!done) return;
  if (done.deleted > 0) {
    console.log(`[ORG-AUDIT] deleted ${done.deleted} audit rows past ${ORG_AUDIT_RETENTION_DAYS}d`);
  }
  if (!done.complete) {
    captureError(new Error("org audit retention left a backlog; it continues next run"), {
      tags: { scope: "org-audit-retention.backlog" },
      extra: { deleted: done.deleted },
    });
  }
}

/** On a refused run: alert when rows are well past the window (no run has happened anywhere). */
async function reportIfOverdue(deps: RetentionTickDeps, now: Date): Promise<void> {
  const overdue = await deps.overdue(now);
  if (overdue === 0) return;
  captureError(new Error("org audit retention is overdue: rows remain past the window"), {
    tags: { scope: "org-audit-retention.overdue" },
    extra: { overdue },
  });
}

/**
 * One scheduled run. "skipped" when the lease is refused: another instance
 * holds it (it does the work, so this one is alive and records its heartbeat)
 * or the acquire failed; either way the database is asked whether rows are
 * overdue, which alerts when no instance has purged for days. "failed"
 * records no heartbeat, so a sweep that keeps failing goes stale in the health
 * check as well as reaching Sentry.
 */
export async function orgAuditRetentionTick(
  deps: RetentionTickDeps = defaults(),
): Promise<"ran" | "skipped" | "failed"> {
  try {
    const now = deps.now();
    const run: { result?: PurgeResult } = {};
    const ran = await deps.lease.runExclusive(async () => {
      run.result = await deps.purge(now);
    });
    recordSchedulerTick(SCHEDULER);
    if (!ran) {
      await reportIfOverdue(deps, now);
      return "skipped";
    }
    reportRun(run.result);
    return "ran";
  } catch (err) {
    logDbFailure("[ORG-AUDIT] retention run failed", err, { level: "error" });
    captureDbFailure("[ORG-AUDIT] retention run failed", err, {
      tags: { scope: "org-audit-retention" },
    });
    return "failed";
  }
}

let intervalId: ReturnType<typeof setInterval> | null = null;
let firstRunTimer: ReturnType<typeof setTimeout> | null = null;

function tick(): void {
  void track("org-audit-retention", orgAuditRetentionTick());
}

export function startOrgAuditRetentionScheduler(): void {
  if (intervalId || firstRunTimer) return;
  if (isOrgAuditRetentionDisabled()) {
    console.warn(
      "[ORG-AUDIT] retention PAUSED (ORG_AUDIT_RETENTION_DISABLED is set): audit rows are kept past the window until it is unset",
    );
    markSchedulerDisabled(SCHEDULER);
    return;
  }
  registerScheduler(SCHEDULER, ORG_AUDIT_PURGE_INTERVAL_MS);
  firstRunTimer = setTimeout(
    newWork(() => {
      firstRunTimer = null;
      tick();
      intervalId = setInterval(newWork(tick), ORG_AUDIT_PURGE_INTERVAL_MS);
      intervalId.unref?.();
    }),
    FIRST_RUN_DELAY_MS,
  );
  firstRunTimer.unref?.();
}

export function stopOrgAuditRetentionScheduler(): void {
  if (firstRunTimer) {
    clearTimeout(firstRunTimer);
    firstRunTimer = null;
  }
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
}
