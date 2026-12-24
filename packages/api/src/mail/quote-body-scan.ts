import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { QUOTE_BODY_SEARCH_TERMS } from "./customer-reply-deadline.js";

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
/** Past this the caller matches the bodies itself instead of sending a long id list. */
export const MAX_QUOTE_BODY_IDS = 2_000;
const MAX_USERS = 500;

export const quoteBodyMatch = {
  OR: QUOTE_BODY_SEARCH_TERMS.map((term) => ({
    body: { contains: escapeLikePattern(term), mode: "insensitive" as const },
  })),
};

interface Scan {
  ids: ReadonlySet<string>;
  /** When the last scan started; every row written before it has been read. */
  scannedAt: number;
  builtAt: number;
}

const scans = new Map<string, Promise<Scan>>();

async function scan(
  userId: string,
  receivedSince: Date,
  shared: readonly object[],
  previous: Scan | undefined,
): Promise<Scan> {
  const startedAt = Date.now();
  const last = previous && startedAt - previous.builtAt < REBUILD_MS ? previous : undefined;
  // Too many to list: nothing to add until the daily rebuild.
  if (last && last.ids.size > MAX_QUOTE_BODY_IDS) return last;
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      receivedAt: { gte: receivedSince },
      ...(last ? { updatedAt: { gte: new Date(last.scannedAt - OVERLAP_MS) } } : {}),
      AND: [...shared, quoteBodyMatch],
    },
    take: MAX_QUOTE_BODY_IDS + 1,
    select: { id: true },
  });
  return {
    ids: new Set([...(last?.ids ?? []), ...rows.map(({ id }) => id)]),
    scannedAt: startedAt,
    builtAt: last?.builtAt ?? startedAt,
  };
}

/**
 * Ids of the user's mail received since `receivedSince` whose body names a
 * quote, or null when there are too many to list. `shared` narrows the scan
 * and must hold only conditions that never turn from false to true without a
 * write to the row. Calls for one user run one after another; a failed scan
 * rejects and leaves nothing behind, so the next call reads everything again.
 */
export async function quoteBodyMailIds(
  userId: string,
  receivedSince: Date,
  shared: readonly object[] = [],
): Promise<string[] | null> {
  const previous = scans.get(userId);
  const next = (async () =>
    scan(userId, receivedSince, shared, await previous?.catch(() => undefined)))();
  scans.delete(userId);
  scans.set(userId, next);
  if (scans.size > MAX_USERS) {
    const oldest = scans.keys().next().value;
    if (oldest !== undefined) scans.delete(oldest);
  }
  try {
    const { ids } = await next;
    return ids.size > MAX_QUOTE_BODY_IDS ? null : [...ids];
  } catch (err) {
    if (scans.get(userId) === next) scans.delete(userId);
    throw err;
  }
}

/** Tests only: forget every scan. */
export function resetQuoteBodyScans(): void {
  scans.clear();
}
