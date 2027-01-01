/**
 * Deletes the model's remembered answers (quote-request-model-queue.ts) and the
 * reasons requests left Today (customer-reply-closed-log.ts) once they are
 * MODEL_READ_KEEP_DAYS old, for every user, whether or not they ever load Today
 * again.
 *
 * Behind no flag, neither theirs nor LOG_RETENTION_ENABLED: rows written while
 * a flag was open must still go after it closes. With no rows a run is one
 * indexed query a day
 * ((event, createdAt)). Two instances running at once only delete the same
 * rows, so there is no lease.
 *
 * The same daily run removes kept coupons and bills whose mail or workspace went while
 * a release without them ran (kept-rows-heal.ts).
 */

import { withSystem } from "../db-tenant.js";
import { track } from "../handover/running-work.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { recordSchedulerTick, registerScheduler } from "../scheduler-heartbeat.js";
import { newWork } from "../work-context.js";
import { CLOSED_EVENT } from "./customer-reply-closed-log.js";
import { healKeptRows } from "./kept-rows-heal.js";
import { MODEL_READ_EVENT, MODEL_READ_KEEP_DAYS } from "./quote-request-model-queue.js";

const event = { in: [MODEL_READ_EVENT, CLOSED_EVENT] };
const DAY_MS = 86_400_000;
const SCHEDULER = "quote-request-read-retention";
export const READ_RETENTION_INTERVAL_MS = DAY_MS;
const FIRST_RUN_DELAY_MS = 12 * 60_000;
const BATCH = 1_000;
const MAX_BATCHES_PER_RUN = 100;

/** Deletes expired answers in bounded pages, oldest first; returns how many. */
export async function deleteExpiredModelReads(now = new Date(), batch = BATCH): Promise<number> {
  const createdAt = { lt: new Date(now.getTime() - MODEL_READ_KEEP_DAYS * DAY_MS) };
  let deleted = 0;
  for (let page = 0; page < MAX_BATCHES_PER_RUN; page++) {
    endIfStopping();
    const found = await withSystem(async (tx) => {
      const rows = await tx.analyticsEvent.findMany({
        where: { event, createdAt },
        orderBy: { createdAt: "asc" },
        take: batch,
        select: { id: true },
      });
      if (rows.length === 0) return 0;
      const { count } = await tx.analyticsEvent.deleteMany({
        where: { id: { in: rows.map(({ id }) => id) }, event, createdAt },
      });
      deleted += count;
      return rows.length;
    });
    if (found < batch) break;
  }
  return deleted;
}

async function tick(): Promise<void> {
  try {
    await deleteExpiredModelReads();
    recordSchedulerTick(SCHEDULER);
  } catch (err) {
    logDbFailure("[quote-request-read] old answers not removed", err, { level: "error" });
    captureDbFailure("[quote-request-read] old answers not removed", err, {
      tags: { scope: SCHEDULER },
    });
  }
  await healKeptRows();
}

let intervalId: ReturnType<typeof setInterval> | null = null;
let firstRunTimer: ReturnType<typeof setTimeout> | null = null;

export function startModelReadRetention(): void {
  if (intervalId || firstRunTimer) return;
  registerScheduler(SCHEDULER, READ_RETENTION_INTERVAL_MS);
  firstRunTimer = setTimeout(
    newWork(() => {
      firstRunTimer = null;
      void track("quote-request-read-retention", tick());
      intervalId = setInterval(newWork(tick), READ_RETENTION_INTERVAL_MS);
      intervalId.unref?.();
    }),
    FIRST_RUN_DELAY_MS,
  );
  firstRunTimer.unref?.();
}

export function stopModelReadRetention(): void {
  if (firstRunTimer) clearTimeout(firstRunTimer);
  if (intervalId) clearInterval(intervalId);
  firstRunTimer = null;
  intervalId = null;
}
