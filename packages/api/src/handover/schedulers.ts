/**
 * Every background scheduler: how it starts, and how it stops again.
 *
 * index.ts starts them once after boot. With API_START_ROLE set, a hand-over
 * also stops them in the old process and starts them in the new one, without a
 * restart (hand-over.ts). A scheduler that is not in this list is never stopped,
 * so two processes would run it: a guard test holds the list to the source.
 */

import { startBackgroundAgent, stopBackgroundAgent } from "../background.js";
import { firstRoundDelayMs } from "../boot-stagger.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { track } from "./running-work.js";

interface Scheduler {
  name: string;
  /**
   * Runs under BACKGROUND_AGENTS_DISABLED too, with the reason: that brake is
   * for model calls, and these only delete what has expired.
   */
  underBrake?: string;
  /** When to start it, given when the first round is due. Left out: then (boot-stagger.ts). */
  startAfterMs?: (firstRoundMs: number) => number;
  load: () => Promise<{ start: (firstRoundMs: number) => unknown; stop: () => void }>;
}

const atOnce = () => 0;
/** These wait 30 s from their start to their first check. */
const waitsByItself = (firstRoundMs: number) => firstRoundMs - 30_000;

export const SCHEDULERS: readonly Scheduler[] = [
  {
    name: "background-agent",
    load: async () => ({ start: startBackgroundAgent, stop: stopBackgroundAgent }),
  },
  {
    name: "mail-action-recovery",
    load: async () => {
      const m = await import("../mail/mail-action-drain.js");
      return { start: m.startMailActionRecovery, stop: m.stopMailActionRecovery };
    },
  },
  {
    // A reminder that fell due during the restart is late already.
    name: "reminder",
    startAfterMs: atOnce,
    load: async () => {
      const m = await import("../pim/reminder-scheduler.js");
      return { start: m.startReminderScheduler, stop: m.stopReminderScheduler };
    },
  },
  {
    // Daily briefing, mail sorting.
    name: "automation",
    // Until the first round it looks after those who have Klorn open.
    startAfterMs: atOnce,
    load: async () => {
      const m = await import("../automation-scheduler.js");
      return { start: m.startAutomationScheduler, stop: m.stopAutomationScheduler };
    },
  },
  {
    // One-shot: retires the AttentionItems the removed GitHub integration left
    // behind. A no-op on every boot after the first.
    name: "github-purge",
    underBrake: "deletes leftovers once, no model call",
    load: async () => {
      const m = await import("../judge/github-legacy-cleanup.js");
      return {
        start: () => track("github-purge", m.purgeLegacyGitHubAttention()),
        stop: () => {},
      };
    },
  },
  {
    // Every 5 minutes per connected user: Naver always, iCloud behind its flag.
    name: "imap",
    startAfterMs: waitsByItself,
    load: async () => {
      const m = await import("../mail/imap-scheduler.js");
      return { start: m.startImapScheduler, stop: m.stopImapScheduler };
    },
  },
  {
    // Flag-gated per tick; dark while OUTLOOK_INBOX_ENABLED is off.
    name: "outlook",
    startAfterMs: waitsByItself,
    load: async () => {
      const m = await import("../mail/outlook-scheduler.js");
      return { start: m.startOutlookScheduler, stop: m.stopOutlookScheduler };
    },
  },
  {
    name: "autonomous-agent",
    load: async () => {
      const m = await import("../agentcore/autonomous-agent-scheduler.js");
      return { start: m.startAutonomousAgent, stop: m.stopAutonomousAgent };
    },
  },
  {
    name: "pattern-learner",
    load: async () => {
      const m = await import("../learning/pattern-learner.js");
      return { start: m.startPatternLearner, stop: m.stopPatternLearner };
    },
  },
  {
    // No-op unless LOG_RETENTION_ENABLED is set.
    name: "log-retention",
    load: async () => {
      const m = await import("../log-retention.js");
      return { start: m.startLogRetentionScheduler, stop: m.stopLogRetentionScheduler };
    },
  },
  {
    // Clears one column on mail the user still has; log retention deletes rows
    // from log tables. No-op unless HTML_BODY_PRUNE_ENABLED is set.
    name: "html-body-prune",
    load: async () => {
      const m = await import("../mail/html-body-prune.js");
      return { start: m.startHtmlBodyPruneScheduler, stop: m.stopHtmlBodyPruneScheduler };
    },
  },
  {
    // Not behind TEAMS_ENABLED: rows written while Teams was open must still
    // age out (org/audit-retention.ts).
    name: "org-audit-retention",
    load: async () => {
      const m = await import("../org/audit-retention.js");
      return { start: m.startOrgAuditRetentionScheduler, stop: m.stopOrgAuditRetentionScheduler };
    },
  },
  {
    // Remembered quote-request reads go after 100 days, for every user; kept coupons
    // and bills whose mail was deleted while an older release ran (kept-rows-heal.ts).
    name: "quote-request-read-retention",
    underBrake: "deletes expired answers and leftovers, no model call",
    load: async () => {
      const m = await import("../mail/quote-request-read-retention.js");
      return { start: m.startModelReadRetention, stop: m.stopModelReadRetention };
    },
  },
  {
    name: "slack-episodes",
    underBrake:
      "the webhook keeps storing, so the 7-day text purge must run; its judge pass stands down",
    load: async () => {
      const m = await import("../slack/scheduler.js");
      return { start: m.startSlackScheduler, stop: m.stopSlackScheduler };
    },
  },
  {
    name: "kakao-import",
    underBrake:
      "uploaded chat text must keep expiring after 7 days; its processing pass stands down",
    load: async () => {
      const m = await import("../kakao-import/scheduler.js");
      return { start: m.startKakaoImportScheduler, stop: m.stopKakaoImportScheduler };
    },
  },
  {
    // Pending account purges in object storage (hourly). While
    // OBJECT_STORAGE_ENABLED is off a tick only counts pending records.
    name: "storage-purge",
    load: async () => {
      const m = await import("../storage/purge-sweep.js");
      return { start: m.startStoragePurgeScheduler, stop: m.stopStoragePurgeScheduler };
    },
  },
  {
    // Primary grants' Google addresses, for the revoke's shared-grant check.
    name: "google-address-backfill",
    load: async () => {
      const m = await import("../auth/google-address-backfill.js");
      return { start: m.startGoogleAddressBackfill, stop: m.stopGoogleAddressBackfill };
    },
  },
  {
    // Data wipes whose purge did not commit (every 10 minutes).
    name: "data-wipe",
    load: async () => {
      const m = await import("../privacy/data-wipe-sweep.js");
      return { start: m.startDataWipeSweep, stop: m.stopDataWipeSweep };
    },
  },
  {
    // Reads and runs nothing while DRIVE_SUMMARIES_ENABLED or DRIVE_ENABLED is off.
    name: "drive-summary",
    load: async () => {
      const m = await import("../drive/summary-job.js");
      return { start: m.startDriveSummaryScheduler, stop: m.stopDriveSummaryScheduler };
    },
  },
  {
    // Reads and calls nothing while DRIVE_ENABLED or GOOGLE_DRIVE_ENABLED is off.
    name: "drive-google-refresh",
    load: async () => {
      const m = await import("../drive/google-drive-refresh-job.js");
      return { start: m.startDriveGoogleRefreshScheduler, stop: m.stopDriveGoogleRefreshScheduler };
    },
  },
];

const started = new Map<string, () => void>();
const waiting = new Set<NodeJS.Timeout>();
/** Raised by every stop, so a scheduler still loading then does not start after it. */
let round = 0;

/**
 * Starts every scheduler that is not running, each at its time. One that fails
 * to load leaves the others.
 */
export async function startSchedulers(options: {
  brake: boolean;
  firstRoundMs?: number;
  schedulers?: readonly Scheduler[];
}): Promise<void> {
  const mine = round;
  const firstRoundMs = options.firstRoundMs ?? firstRoundDelayMs();
  console.log(`[STARTUP] first round of the background work in ${firstRoundMs / 1000}s`);
  const startOne = async ({ name, load }: Scheduler) => {
    try {
      const { start, stop } = await load();
      if (mine !== round || started.has(name)) return;
      started.set(name, stop);
      await start(firstRoundMs);
    } catch (err) {
      logDbFailure("[STARTUP] scheduler failed to start", err, {
        level: "error",
        ids: { scheduler: name },
      });
      captureDbFailure("[STARTUP] scheduler failed to start", err, {
        tags: { context: `startup:${name}` },
      });
    }
  };
  await Promise.all(
    (options.schedulers ?? SCHEDULERS).map((scheduler) => {
      if (options.brake && !scheduler.underBrake) return undefined;
      const afterMs = scheduler.startAfterMs?.(firstRoundMs) ?? firstRoundMs;
      if (afterMs <= 0) return startOne(scheduler);
      const timer = setTimeout(() => {
        waiting.delete(timer);
        void startOne(scheduler);
      }, afterMs);
      waiting.add(timer);
      return undefined;
    }),
  );
}

/** Clears every scheduler's timers. A run under way goes on (running-work.ts). */
export function stopSchedulers(): void {
  round += 1;
  for (const timer of waiting) clearTimeout(timer);
  waiting.clear();
  for (const stop of started.values()) stop();
  started.clear();
}
