/**
 * The Slack scheduler (docs/providers/slack.md §3, §11): every 30 s, under the
 * "slack-episodes" row lease so only one instance works at a time.
 *
 * - The retention purge runs at most every 10 minutes and runs even while
 *   SLACK_ENABLED is off: switching the flag off must not stop stored Slack
 *   text from expiring.
 * - While the flag is on, each tick also judges ready episodes
 *   (judge-sweep.ts), then re-judges a few keyword-fallback verdicts
 *   (rejudge.ts); both stand down under BACKGROUND_AGENTS_DISABLED.
 * - While the flag is off, ticks between purges touch no database at all.
 */

import { slackLive } from "../config.js";
import { track } from "../handover/running-work.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { recordSchedulerTick, registerScheduler } from "../scheduler-heartbeat.js";
import { createSchedulerLease } from "../scheduler-lease.js";
import { newWork } from "../work-context.js";
import { judgeReadySlackEpisodes } from "./judge-sweep.js";
import { purgeExpiredSlackData } from "./purge.js";
import { rejudgeFallbackSlackEpisodes } from "./rejudge.js";

export const SLACK_SCHEDULER_INTERVAL_MS = 30_000;
export const SLACK_PURGE_INTERVAL_MS = 10 * 60_000;
const LOG_PREFIX = "[SLACK]";

const slackLease = createSchedulerLease({ name: "slack-episodes", logPrefix: LOG_PREFIX });
let lastPurgeAt = 0;

/** Test seam: forget when the last purge ran. */
export function resetSlackSchedulerState(): void {
  lastPurgeAt = 0;
}

/** One tick's work, run under the lease. */
export async function runSlackWork(now: Date = new Date()): Promise<void> {
  if (now.getTime() - lastPurgeAt >= SLACK_PURGE_INTERVAL_MS) {
    // Stamped before the attempt: a failing purge is retried after the
    // interval, not hammered every tick.
    lastPurgeAt = now.getTime();
    const purged = await purgeExpiredSlackData(now);
    if (purged.messages > 0 || purged.episodes > 0) {
      console.log(
        `${LOG_PREFIX} retention: deleted ${purged.messages} messages, ${purged.episodes} episodes`,
      );
    }
  }
  if (!slackLive()) return;
  await judgeReadySlackEpisodes(now);
  // After the fresh episodes: a slow re-judge never delays a new judgment. Its
  // own clock, since the judge pass may have taken minutes.
  await rejudgeFallbackSlackEpisodes(new Date());
}

export async function slackSchedulerTick(
  now: Date = new Date(),
  lease: { runExclusive(work: () => Promise<void>): Promise<boolean> } = slackLease,
): Promise<void> {
  try {
    const purgeDue = now.getTime() - lastPurgeAt >= SLACK_PURGE_INTERVAL_MS;
    if (slackLive() || purgeDue) await lease.runExclusive(() => runSlackWork(now));
    recordSchedulerTick("slack-episodes");
  } catch (err) {
    logDbFailure("[SLACK] tick failed", err, { level: "error" });
    captureDbFailure("[SLACK] tick failed", err, { tags: { scope: "slack.scheduler" } });
  }
}

let intervalId: ReturnType<typeof setInterval> | null = null;

export function startSlackScheduler(): void {
  if (intervalId) return;
  registerScheduler("slack-episodes", SLACK_SCHEDULER_INTERVAL_MS);
  intervalId = setInterval(
    newWork(() => {
      void track("slack-episodes", slackSchedulerTick());
    }),
    SLACK_SCHEDULER_INTERVAL_MS,
  );
  intervalId.unref?.();
}

export function stopSlackScheduler(): void {
  if (intervalId) clearInterval(intervalId);
  intervalId = null;
}
