import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { captureDbFailure } from "../report-db-failure.js";
import { TimeoutError, withTimeout } from "../with-timeout.js";
import { QUOTE_BODY_SEARCH_TERMS } from "./customer-reply-deadline.js";
import { MAX_WIDE_MAIL_IDS } from "./quote-request-shortlist.js";
import { wideShortlistIds } from "./quote-request-wide-search.js";

/**
 * Which of a user's mails name a quote in their BODY, remembered per process.
 *
 * Today asks this about twice a minute, and matching the words reads the whole
 * body of every mail in the window each time. The answer for a mail only
 * changes when its row is written, so after the first scan only rows written
 * since the last one (`updatedAt`) are read.
 *
 * It is a shortlist: the caller still filters on owner, window, labels and
 * bulk mail, and classifyCustomerRequest decides. So an id that no longer
 * matches, or whose mail is gone, is harmless; a missing one would not be.
 */

/** Rows written while the last scan ran, or by a server whose clock is a little behind. */
const OVERLAP_MS = 10 * 60_000;
/** Start over daily, so ids that left the window do not pile up. */
const REBUILD_MS = 24 * 60 * 60_000;
/** Past this none are kept, and the caller matches the bodies itself until the rebuild. */
export const MAX_QUOTE_BODY_IDS = 2_000;
/** Past this the user who asked longest ago is forgotten. */
export const MAX_QUOTE_BODY_USERS = 500;
/** A user's later requests wait for the running scan, so it may not hang. */
export const SCAN_TIMEOUT_MS = 5_000;
/** After a timeout, how long the caller matches the bodies itself before the next scan. */
export const TIMEOUT_PAUSE_MS = 10 * 60_000;

export const quoteBodyMatch = {
  OR: QUOTE_BODY_SEARCH_TERMS.map((term) => ({
    body: { contains: escapeLikePattern(term), mode: "insensitive" as const },
  })),
};

interface Scan {
  /** null: the caller matches the bodies itself (too many ids, or a scan timed out). */
  ids: ReadonlySet<string> | null;
  /** When the last scan started; every row written before it has been read. */
  scannedAt: number;
  /** When to forget this and read everything again. */
  rebuildAt: number;
}

const scans = new Map<string, Promise<Scan>>();

async function scan(
  userId: string,
  receivedSince: Date,
  shared: readonly object[],
  previous: Scan | undefined,
  wide: boolean,
): Promise<Scan> {
  const startedAt = Date.now();
  const last = previous && startedAt < previous.rebuildAt ? previous : undefined;
  if (last?.ids === null) return last;
  const most = wide ? MAX_WIDE_MAIL_IDS : MAX_QUOTE_BODY_IDS;
  const updatedSince = last && new Date(last.scannedAt - OVERLAP_MS);
  const read = wide
    ? wideShortlistIds(userId, receivedSince, updatedSince, most + 1)
    : prisma.emailMessage.findMany({
        where: {
          userId,
          receivedAt: { gte: receivedSince },
          ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
          AND: [...shared, quoteBodyMatch],
        },
        take: most + 1,
        select: { id: true },
      });
  try {
    const rows = await withTimeout(read, SCAN_TIMEOUT_MS, "quote body scan");
    const ids = new Set([...(last?.ids ?? []), ...rows.map(({ id }) => id)]);
    return {
      ids: ids.size > most ? null : ids,
      scannedAt: startedAt,
      rebuildAt: last?.rebuildAt ?? startedAt + REBUILD_MS,
    };
  } catch (err) {
    if (!(err instanceof TimeoutError)) throw err;
    captureDbFailure("[TODAY] quote body scan timed out", err, {
      tags: { scope: "today.quote-body-scan" },
      extra: { userId },
    });
    return { ids: null, scannedAt: startedAt, rebuildAt: Date.now() + TIMEOUT_PAUSE_MS };
  }
}

/**
 * Ids of the user's mail received since `receivedSince` whose body names a
 * quote, or null when the caller must match the bodies itself: too many to
 * list, or a scan that took too long. `shared` narrows the scan
 * and must hold only conditions that never turn from false to true without a
 * write to the row. Calls for one user run one after another; a failed scan
 * rejects and leaves nothing behind, so the next call reads everything again.
 * `wide` scans body, subject and preview with the wider terms of
 * quote-request-shortlist.ts, always without bulk mail, and is remembered
 * apart, so a user moving in or out of that flag never reads the other's ids.
 */
export async function quoteBodyMailIds(
  userId: string,
  receivedSince: Date,
  shared: readonly object[] = [],
  wide = false,
): Promise<string[] | null> {
  const key = wide ? `${userId}\u0000wide` : userId;
  const previous = scans.get(key);
  const next = (async () =>
    scan(userId, receivedSince, shared, await previous?.catch(() => undefined), wide))();
  scans.delete(key);
  scans.set(key, next);
  if (scans.size > MAX_QUOTE_BODY_USERS) {
    const oldest = scans.keys().next().value;
    if (oldest !== undefined) scans.delete(oldest);
  }
  try {
    const { ids } = await next;
    return ids && [...ids];
  } catch (err) {
    if (scans.get(key) === next) scans.delete(key);
    throw err;
  }
}

/** Tests only: forget every scan. */
export function resetQuoteBodyScans(): void {
  scans.clear();
}
