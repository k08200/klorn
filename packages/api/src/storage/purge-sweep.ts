/**
 * The hourly purge sweep (step D3 of docs/providers/unified-platform-plan.md).
 * It finishes what a deletion started: every due StoragePurge record gets one
 * pass (storage/durable-purge.ts). A failed pass is retried with backoff
 * (purge-queue.ts); a pass that started after the late-upload grace and emptied
 * the prefix deletes the record.
 *
 * Off (OBJECT_STORAGE_ENABLED, read per tick): a tick runs no purge and only
 * counts the pending records. The scheduler still registers its heartbeat, so
 * the flag can flip without a restart and the health check never reports it
 * missing. Like every scheduler it is not started while
 * BACKGROUND_AGENTS_DISABLED is set; pending purges then wait (a deletion's own
 * first pass still runs).
 *
 * Purges that cannot run are not silent: when records are pending and the sweep
 * cannot run them (storage off, here and at boot; background work disabled, at
 * boot), one warning and one Sentry event (`scope: storage.purge.stalled`) go
 * out per process, with the count only. Objects of deleted accounts stay in the
 * bucket meanwhile, and a user whose account remains gets `account-purging` on
 * every upload; the operator action is in the plan's D3 runbook.
 *
 * One sweep at a time: a tick that finds the previous sweep still running does
 * nothing. A sweep handles at most PURGE_SWEEP_BATCH records, one after the
 * other, and each pass is bounded by PURGE_DEADLINE_MS, so a sweep ends well
 * inside its interval even against a bucket that times out on every call.
 *
 * Runs on the global client. When the app role drops BYPASSRLS it moves to
 * `withSystem` (db-tenant.ts): the sweep reads every user's record.
 */

import { objectStorageEnabled } from "../config.js";
import { track } from "../handover/running-work.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { recordSchedulerTick, registerScheduler } from "../scheduler-heartbeat.js";
import { captureError } from "../sentry.js";
import { newWork } from "../work-context.js";
import { countPendingPurges, duePurges, PURGE_RETRY_BASE_MS } from "./purge-queue.js";

/** The sweep runs once an hour; the first retry waits exactly one sweep. */
export const PURGE_SWEEP_INTERVAL_MS = PURGE_RETRY_BASE_MS;
/** Let the server finish booting before the first sweep. */
const FIRST_SWEEP_DELAY_MS = 5 * 60_000;
/**
 * Records one sweep handles. 25 passes of at most PURGE_DEADLINE_MS (45 s,
 * user-storage.ts) is under 19 minutes, well inside the hour; the rest wait for
 * the next sweep.
 */
export const PURGE_SWEEP_BATCH = 25;

export interface PurgeSweepResult {
  state: "off" | "busy" | "ran";
  passes: number;
  done: number;
  failed: number;
}

let running = false;
let stalledReported = false;

export type StalledPurgeReason = "object-storage-off" | "background-disabled";

/**
 * Report, once per process, that purges are pending and cannot run. Counts only:
 * no user id, no key. Answers the number pending.
 */
async function reportStalledPurges(reason: StalledPurgeReason): Promise<number> {
  const pending = await countPendingPurges();
  if (pending === 0 || stalledReported) return pending;
  stalledReported = true;
  console.warn(
    `[STORAGE] ${pending} account purges are pending but cannot run (${reason}): ` +
      "their objects stay in the bucket and those users cannot upload. See the D3 purge runbook.",
  );
  captureError(new Error("account purges are pending but the sweep cannot run"), {
    tags: { scope: "storage.purge.stalled", reason },
    extra: { pending },
  });
  return pending;
}

/**
 * Boot check (index.ts): pending purges with object storage off or with
 * background work disabled are reported. Reads nothing when the sweep can run.
 * Never throws.
 */
export async function checkStoragePurgesAtStartup(opts: {
  backgroundDisabled: boolean;
}): Promise<void> {
  const reason: StalledPurgeReason | null = !objectStorageEnabled()
    ? "object-storage-off"
    : opts.backgroundDisabled
      ? "background-disabled"
      : null;
  if (reason === null) return;
  try {
    await reportStalledPurges(reason);
  } catch (err) {
    logDbFailure("[STORAGE] could not count pending purges at startup", err, { level: "error" });
    captureDbFailure("[STORAGE] could not count pending purges at startup", err, {
      tags: { scope: "storage.purge.startup" },
    });
  }
}

/** Tests only: the once-per-process report again. */
export function resetStalledPurgeReportForTests(): void {
  stalledReported = false;
}

async function sweepDue(): Promise<PurgeSweepResult> {
  const { runPurgePass } = await import("./durable-purge.js");
  const result: PurgeSweepResult = { state: "ran", passes: 0, done: 0, failed: 0 };
  for (const userId of await duePurges(new Date(), PURGE_SWEEP_BATCH)) {
    const pass = await runPurgePass(userId);
    result.passes += 1;
    if (pass.outcome === "done") result.done += 1;
    if (pass.outcome === "failed") result.failed += 1;
  }
  // Replaced and removed profile photos whose deletion the bucket refused.
  const { sweepRetiredPhotos } = await import("../profile-photo/photo-store.js");
  await sweepRetiredPhotos();
  return result;
}

/** One sweep over the due records. A pass that cannot record its outcome throws. */
export async function runStoragePurgeSweep(): Promise<PurgeSweepResult> {
  if (!objectStorageEnabled()) {
    await reportStalledPurges("object-storage-off");
    return { state: "off", passes: 0, done: 0, failed: 0 };
  }
  if (running) return { state: "busy", passes: 0, done: 0, failed: 0 };
  running = true;
  try {
    const result = await sweepDue();
    if (result.passes > 0) {
      console.log(
        `[STORAGE] purge sweep: ${result.passes} passes, ${result.done} finished, ${result.failed} failed`,
      );
    }
    return result;
  } finally {
    running = false;
  }
}

let intervalId: ReturnType<typeof setInterval> | null = null;
let firstRunTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * One scheduled sweep. The heartbeat is recorded when a sweep ENDS, and not for
 * a tick that found the previous sweep still running: a sweep that hangs goes
 * stale in the health check instead of looking alive. A sweep that throws is
 * reported and records no heartbeat either.
 */
export async function storagePurgeTick(): Promise<void> {
  try {
    const result = await runStoragePurgeSweep();
    if (result.state !== "busy") recordSchedulerTick("storage-purge");
  } catch (err) {
    logDbFailure("[STORAGE] purge sweep failed", err, { level: "error" });
    captureDbFailure("[STORAGE] purge sweep failed", err, {
      tags: { scope: "storage.purge.sweep" },
    });
  }
}

function tick(): void {
  void track("storage-purge", storagePurgeTick());
}

export function startStoragePurgeScheduler(): void {
  if (intervalId || firstRunTimer) return;
  registerScheduler("storage-purge", PURGE_SWEEP_INTERVAL_MS);
  firstRunTimer = setTimeout(
    newWork(() => {
      firstRunTimer = null;
      tick();
      intervalId = setInterval(newWork(tick), PURGE_SWEEP_INTERVAL_MS);
      intervalId.unref?.();
    }),
    FIRST_SWEEP_DELAY_MS,
  );
  firstRunTimer.unref?.();
}

export function stopStoragePurgeScheduler(): void {
  if (firstRunTimer) {
    clearTimeout(firstRunTimer);
    firstRunTimer = null;
  }
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
}
