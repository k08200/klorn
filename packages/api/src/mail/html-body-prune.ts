/**
 * Storage retention for the largest column in the schema: EmailMessage.htmlBody.
 *
 * Measured on prod 2026-11-30: 246 MB of a 500 MB database, and `htmlBody`
 * alone was 107 MB of it (44%) over 7,406 rows — larger than every other
 * table put together, growing ~15-19 MB per month per actively-synced
 * account. Nothing removed it. log-retention.ts deletes rows from
 * operational LOG tables and deliberately leaves mail alone; a mail row is
 * deleted only when the mail leaves the provider's INBOX (email-sync.ts
 * reconcile). So the retention policy for the biggest column we store was
 * the user's own habit of archiving mail.
 *
 * This sweep clears `htmlBody` on mail older than the window and stamps
 * `htmlBodyPrunedAt`. The mail row, its lane, its ledger and its plain-text
 * `body` all stay: only the rich-rendering copy goes, and the reader fetches
 * that back from the provider on demand (`rehydrateHtmlBody`).
 *
 * GMAIL ONLY, and that is not a simplification — it is the whole safety
 * argument. We may drop a copy only where we can get it back, and
 * `fetchGmailEmailById` is the one single-message body fetch wired up today.
 * Outlook and IMAP rows are never pruned. This costs nothing: of the 44 MB
 * prunable at 60 days on prod, 37 MB was the primary Google account and
 * 6.9 MB linked GOOGLE accounts — Outlook and IMAP held none of it.
 *
 * OFF by default per the flag doctrine — set HTML_BODY_PRUNE_ENABLED=true.
 * When off the scheduler reports itself disabled-by-design to the heartbeat
 * registry instead of going missing.
 */

import { prisma } from "../db.js";
import { track } from "../handover/running-work.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  markSchedulerDisabled,
  recordSchedulerTick,
  registerScheduler,
} from "../scheduler-heartbeat.js";
import { newWork } from "../work-context.js";
import { resolveMailClient } from "./gmail.js";
import { fetchGmailEmailById } from "./gmail-fetch.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FIRST_SWEEP_DELAY_MS = 10 * 60 * 1000; // after log retention's, not with it

/**
 * How long a mail keeps its stored HTML.
 *
 * Shipped at 60 days and cut to 30 on 2026-12-01, once the sweep had run for
 * real and the rehydrate was proven in production (a pruned mail opened and
 * came back with its HTML fetched from Gmail). 60 was the cautious number for
 * a path nobody had exercised; the caution is spent.
 *
 * Measured on prod the day of the cut, against the 65 MB of stored HTML left
 * after the first sweep: 30 days frees another 31 MB, 14 days 47 MB, 7 days
 * 55 MB. 30 is where the curve stops paying for itself — it roughly halves
 * the monthly growth, and a mail inside a month is one someone may still
 * open without a provider round-trip.
 */
export const HTML_BODY_RETENTION_DAYS = 30;

/** Rows per UPDATE. Bounded so no single statement locks the table. */
const PRUNE_BATCH_SIZE = 500;

/** How long a reader waits on Google before falling back to the plain body. */
const REHYDRATE_TIMEOUT_MS = 5_000;

/**
 * Hard ceiling on pages per tick: 1,000 × 500 is 500k mails, orders of
 * magnitude past anything real. The keyset cursor already guarantees the loop
 * advances, so this is only here so that a future change which breaks that
 * guarantee degrades into a reported stop instead of pinning a CPU until the
 * process runs out of memory.
 */
const MAX_ROUNDS = 1_000;

export function isHtmlBodyPruneEnabled(): boolean {
  return (
    process.env.HTML_BODY_PRUNE_ENABLED === "true" || process.env.HTML_BODY_PRUNE_ENABLED === "1"
  );
}

export function htmlBodyPruneCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - HTML_BODY_RETENTION_DAYS * DAY_MS);
}

/**
 * `createdAt`, never `receivedAt`.
 *
 * `receivedAt` comes from the mail's own Date header and real mail lies: prod
 * holds rows dated 2612-01-14 and 2025-02-17. A `receivedAt` cutoff would
 * never reach the ones in the future, and would prune a mail dated in the
 * past the moment it arrived. `createdAt` is when WE stored the row — the
 * only clock here we control.
 */
function prunableWhere(cutoff: Date) {
  return {
    createdAt: { lt: cutoff },
    htmlBody: { not: null },
  } as const;
}

/** One row as the sweep reads it: enough to decide, page and write. */
type PrunableRow = {
  id: string;
  userId: string;
  linkedInboxAccountId: string | null;
  createdAt: Date;
};

/** Whether this one mail's account can still serve a body fetch. */
async function isFetchableAccount(
  userId: string,
  linkedInboxAccountId: string | null,
): Promise<boolean> {
  if (!linkedInboxAccountId) return (await fetchablePrimaryUserIds([userId])).has(userId);
  const row = await prisma.linkedInboxAccount.findFirst({
    where: { id: linkedInboxAccountId, userId, provider: "GOOGLE", needsReconnect: false },
    select: { id: true },
  });
  // No row means Outlook, IMAP, an account awaiting reconnect, or an id that
  // no longer exists. All of them: keep the HTML. Losing a body we cannot get
  // back is the one outcome this whole module exists to avoid.
  return row !== null;
}

/**
 * Of these users, the ones whose PRIMARY Google account can still be fetched.
 *
 * `UserToken` carries no needsReconnect flag; a dead primary is one whose
 * refresh token is gone, which is what the "[GOOGLE] No refresh_token and
 * token expired — needs reconnect" line reports. Six production users were in
 * that state on 2026-11-30, so this is not hypothetical: without the check the
 * sweep would clear their bodies and nothing could fetch them back.
 */
async function fetchablePrimaryUserIds(userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const tokens = await prisma.userToken.findMany({
    where: { userId: { in: [...userIds] }, provider: "google", refreshToken: { not: null } },
    select: { userId: true },
  });
  return new Set(tokens.map((t) => t.userId));
}

/**
 * The ids in one page whose mail we could fetch again — two queries for the
 * page, not two per row. A 500-row page would otherwise cost 500 round-trips
 * to learn at most a handful of distinct accounts.
 *
 * Both lookups stay keyed by (userId, id). The ownership scope is what stops
 * one user's linked account from vouching for another user's mail.
 */
async function fetchableIds(rows: readonly PrunableRow[]): Promise<string[]> {
  const linkedIds = [...new Set(rows.map((r) => r.linkedInboxAccountId).filter((v) => v !== null))];
  const primaryUserIds = [
    ...new Set(rows.filter((r) => r.linkedInboxAccountId === null).map((r) => r.userId)),
  ];

  const [linkedRows, healthyPrimary] = await Promise.all([
    linkedIds.length > 0
      ? prisma.linkedInboxAccount.findMany({
          where: { id: { in: linkedIds }, provider: "GOOGLE", needsReconnect: false },
          select: { id: true, userId: true },
        })
      : Promise.resolve([] as Array<{ id: string; userId: string }>),
    fetchablePrimaryUserIds(primaryUserIds),
  ]);
  const linked = new Set(linkedRows.map((row) => `${row.userId}:${row.id}`));

  return rows
    .filter((r) =>
      r.linkedInboxAccountId === null
        ? healthyPrimary.has(r.userId)
        : linked.has(`${r.userId}:${r.linkedInboxAccountId}`),
    )
    .map((r) => r.id);
}

/**
 * Clear `htmlBody` on Gmail-backed mail past the window.
 *
 * Returns how many rows were pruned. Never throws: a failure is reported and
 * the sweep gives up until the next tick, because nothing here is urgent and
 * a half-finished pass is as good as a whole one.
 */
export async function runHtmlBodyPruneSweep(
  now: Date = new Date(),
  batchSize: number = PRUNE_BATCH_SIZE,
): Promise<number> {
  const cutoff = htmlBodyPruneCutoff(now);
  let pruned = 0;
  // Keyset cursor over (createdAt, id). Paging by "the oldest N that still
  // match" would stall the moment a full page holds nothing prunable — a
  // user's IMAP mail keeps its HTML by design (imap-sync.ts stores it), so
  // 500 old IMAP rows at the head would hide every Gmail row behind them and
  // the sweep would quietly do nothing forever. The cursor steps past rows it
  // did not prune instead of re-reading them.
  let after: { createdAt: Date; id: string } | null = null;
  try {
    for (let round = 0; ; round++) {
      endIfStopping();
      if (round >= MAX_ROUNDS) {
        console.warn(
          `[HTML-PRUNE] stopped at the ${MAX_ROUNDS}-page ceiling; cursor not advancing`,
        );
        break;
      }
      // Annotated, not inferred: the query's own `where` reads `after`, which
      // is derived from this result, so letting tsc infer it is circular
      // (TS7022).
      const page: PrunableRow[] = await prisma.emailMessage.findMany({
        where: {
          htmlBody: { not: null },
          AND: [
            { createdAt: { lt: cutoff } },
            // Strictly after the last row seen, in the same (createdAt, id)
            // order — id breaks ties so rows stored in the same millisecond
            // can neither repeat nor be skipped.
            ...(after
              ? [
                  {
                    OR: [
                      { createdAt: { gt: after.createdAt } },
                      { createdAt: after.createdAt, id: { gt: after.id } },
                    ],
                  },
                ]
              : []),
          ],
        },
        select: { id: true, userId: true, linkedInboxAccountId: true, createdAt: true },
        take: batchSize,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      if (page.length === 0) break;

      const ids = await fetchableIds(page);
      if (ids.length > 0) {
        const { count } = await prisma.emailMessage.updateMany({
          // Re-assert the predicate rather than updating blindly by id: a
          // concurrent reconcile may have deleted the row, or a second sweep
          // instance pruned it, between the read above and this write. (A
          // re-sync is NOT a case here — email-firewall.ts only fills htmlBody
          // when the row has none, so stored HTML is never rewritten.)
          where: { id: { in: ids }, ...prunableWhere(cutoff) },
          data: { htmlBody: null, htmlBodyPrunedAt: now },
        });
        pruned += count;
      }

      // A short page is the tail. Otherwise advance the cursor past this page
      // — which happens whether or not anything in it was prunable.
      if (page.length < batchSize) break;
      const last = page[page.length - 1];
      if (!last) break;
      after = { createdAt: last.createdAt, id: last.id };
    }
  } catch (err) {
    logDbFailure("[HTML-PRUNE] sweep failed", err, { level: "error" });
    captureDbFailure("[HTML-PRUNE] sweep failed", err, {
      tags: { scope: "mail.html-body-prune" },
    });
    return pruned;
  }
  if (pruned > 0) {
    console.log(
      `[HTML-PRUNE] cleared htmlBody on ${pruned} mail(s) older than ${HTML_BODY_RETENTION_DAYS}d`,
    );
  }
  return pruned;
}

/**
 * Fetch a pruned mail's HTML back from its provider, for one read.
 *
 * Deliberately does NOT write it back. Storing it again would undo the sweep
 * until the next tick and put us back where we started for anyone who browses
 * old mail; the caller already has the string it needs in memory.
 *
 * Returns null whenever the body cannot be had — not pruned, not Gmail, no
 * token, provider error. Every caller must degrade to the plain-text body,
 * which is exactly what it does for a mail that never had HTML.
 */
export async function rehydrateHtmlBody(
  userId: string,
  email: {
    gmailId: string;
    linkedInboxAccountId: string | null;
    htmlBody: string | null;
    htmlBodyPrunedAt: Date | null;
  },
): Promise<string | null> {
  // Only a row we know we pruned is worth a fetch. Written as truthiness, not
  // `=== null`: a caller can hand over a row selected without these columns,
  // where the strict form reads `undefined !== null` as "pruned" and sends
  // the reader to Google for a mail that never had HTML.
  if (email.htmlBody || !email.htmlBodyPrunedAt) return null;
  if (!(await isFetchableAccount(userId, email.linkedInboxAccountId))) return null;

  try {
    // A LINKED account passes its own resolved client; the primary passes
    // null and lets fetchGmailEmailById resolve its own. That is not a
    // detail: the function branches on this argument, and a non-null client
    // takes the "linked-inbox auth error" path, which deliberately does NOT
    // call markGoogleTokenForReconnect. Passing a resolved primary client
    // would therefore hide a dead primary token behind a warning that says
    // the opposite of what happened (gmail-fetch.ts:526-540). Null here keeps
    // a primary read behaving like every other primary read in the app.
    const linkedAuth = email.linkedInboxAccountId
      ? await resolveMailClient(userId, email.linkedInboxAccountId)
      : null;
    if (email.linkedInboxAccountId && !linkedAuth) return null;

    // skipAttachments: a rehydrate wants the body. Downloading the mail's
    // attachment bytes to render its text would cost a multiple of the fetch
    // and feed nothing — the reader loads attachments on its own path.
    //
    // The timeout exists because this turned a pure DB read into a request
    // that waits on Google. googleapis sets no deadline of its own, so a
    // stalled call would hold the reader open indefinitely; the mail still
    // renders from its plain-text body, so giving up is cheap.
    const raw = await withTimeout(
      fetchGmailEmailById(userId, email.gmailId, linkedAuth, { skipAttachments: true }),
      REHYDRATE_TIMEOUT_MS,
    );
    return raw?.htmlBody || null;
  } catch (err) {
    logDbFailure("[HTML-PRUNE] rehydrate failed", err, { ids: { gmailId: email.gmailId } });
    return null;
  }
}

/** Resolve to null if the promise has not settled in time. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

let intervalId: ReturnType<typeof setInterval> | null = null;
let firstRunTimer: ReturnType<typeof setTimeout> | null = null;

export function startHtmlBodyPruneScheduler(): void {
  if (intervalId || firstRunTimer) return;

  if (!isHtmlBodyPruneEnabled()) {
    console.log("[HTML-PRUNE] disabled (set HTML_BODY_PRUNE_ENABLED=true to enable)");
    markSchedulerDisabled("html-body-prune");
    return;
  }

  console.log(`[HTML-PRUNE] sweep started (every 6h, keeping ${HTML_BODY_RETENTION_DAYS}d)`);
  registerScheduler("html-body-prune", SWEEP_INTERVAL_MS);

  firstRunTimer = setTimeout(
    newWork(() => {
      firstRunTimer = null;
      recordSchedulerTick("html-body-prune");
      void track("html-body-prune", runHtmlBodyPruneSweep());
      intervalId = setInterval(
        newWork(() => {
          recordSchedulerTick("html-body-prune");
          void track("html-body-prune", runHtmlBodyPruneSweep());
        }),
        SWEEP_INTERVAL_MS,
      );
    }),
    FIRST_SWEEP_DELAY_MS,
  );
  firstRunTimer.unref?.();
}

export function stopHtmlBodyPruneScheduler(): void {
  if (firstRunTimer) {
    clearTimeout(firstRunTimer);
    firstRunTimer = null;
  }
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log("[HTML-PRUNE] sweep stopped");
  }
}
