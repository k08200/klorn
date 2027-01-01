/**
 * Which of a user's mails may be put to the model read of quote requests
 * (quote-request-model-read.ts): every open mail in Today's window written by
 * a person, newest first. No word in the mail decides it. A word list did
 * before, and on new mail it named only 100 of 120 requests, so the model
 * never saw the rest.
 *
 * Only id, sender and date are read, never a body, and after the first scan
 * only rows written since the last one. While QUOTE_REQUEST_FORMS_ENABLED is open
 * to the user, automated senders count too, and the user's own addresses: a
 * website's form sends from either for its visitor, and no rule on the mail's
 * looks told all of them from a notice.
 */

import { quoteRequestFormsOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { isAutomatedSender } from "../judge/keyword-policy.js";
import { loadOwnAddresses } from "../pim/coattendance/coattendance-store.js";
import { QUOTE_BODY_SEARCH_TERMS, QUOTE_SHORT_SEARCH_TERMS } from "./customer-reply-deadline.js";
import { extractEmailAddress } from "./email-address.js";

/** Newest mails kept per user. At 60 reads a day the model gets no further back. */
export const MAX_UNREAD_IDS = 5_000;
/** Rows written while the last scan ran, or by a server whose clock is a little behind. */
const OVERLAP_MS = 10 * 60_000;
/** Start over daily, so ids that left the window or an account since linked are put right. */
const REBUILD_MS = 24 * 60 * 60_000;
const MAX_USERS = 500;

interface Scan {
  /** Mail id → when it was received. */
  mails: ReadonlyMap<string, number>;
  scannedAt: number;
  rebuildAt: number;
}

const scans = new Map<string, Scan>();

/**
 * The mails a person wrote to the user, newest first: neither an
 * automated sender nor one of the user's own addresses, unless website forms are
 * read for the user. `open` is the filter of
 * Today's page query (owner, window, unanswered, connected mailbox, no bulk
 * mail). An id may be stale, so the caller fetches by id with `open` again.
 */
export async function personalMails(
  userId: string,
  open: object,
): Promise<{ id: string; receivedAt: Date }[]> {
  const startedAt = Date.now();
  const known = scans.get(userId);
  const last = known && startedAt < known.rebuildAt ? known : undefined;
  const rows = await prisma.emailMessage.findMany({
    where: {
      ...open,
      userId,
      ...(last ? { updatedAt: { gte: new Date(last.scannedAt - OVERLAP_MS) } } : {}),
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: MAX_UNREAD_IDS,
    select: { id: true, from: true, receivedAt: true },
  });
  const own = rows.length ? await loadOwnAddresses(userId) : new Set<string>();
  const mails = new Map(last?.mails);
  const formsOpen = quoteRequestFormsOpenTo(userId);
  for (const { id, from, receivedAt } of rows) {
    const nobodys = isAutomatedSender(from) || own.has(extractEmailAddress(from).toLowerCase());
    if (nobodys && !formsOpen) continue;
    mails.set(id, receivedAt.getTime());
  }
  const newest = [...mails].sort(([, a], [, b]) => b - a).slice(0, MAX_UNREAD_IDS);
  scans.delete(userId);
  scans.set(userId, {
    mails: new Map(newest),
    scannedAt: startedAt,
    rebuildAt: last?.rebuildAt ?? startedAt + REBUILD_MS,
  });
  if (scans.size > MAX_USERS) {
    const oldest = scans.keys().next().value;
    if (oldest !== undefined) scans.delete(oldest);
  }
  return newest.map(([id, at]) => ({ id, receivedAt: new Date(at) }));
}

const names = (text: string | null, terms: readonly string[]) => {
  const lower = (text ?? "").toLowerCase();
  return terms.some((term) => lower.includes(term.toLowerCase()));
};

/** Whether the page query's own terms name the mail (Today then lists it without the model). */
export function onPageShortlist(mail: {
  subject: string;
  body: string | null;
  snippet: string | null;
}): boolean {
  return (
    names(mail.body, QUOTE_BODY_SEARCH_TERMS) ||
    names(mail.subject, QUOTE_SHORT_SEARCH_TERMS) ||
    names(mail.snippet, QUOTE_SHORT_SEARCH_TERMS)
  );
}

/** Tests only: forget every scan. */
export function resetPersonalMailScans(): void {
  scans.clear();
}
