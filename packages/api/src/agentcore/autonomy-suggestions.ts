/**
 * Whom the user might approve for unattended replies (epic #1844,
 * "per-contact consent"). The sent history only ever SUGGESTS; consent is the
 * user's explicit approval (autonomy-grants.ts), never an inference.
 *
 * A contact is suggested per inbox when the user sent it at least
 * SUGGEST_MIN_SENDS mails as the sole To, at least SUGGEST_MIN_AUTHORED of
 * them provably human-written
 * (auto-mode-sent-evidence.ts humanAuthored). A contact with any grant row on
 * that inbox, active or revoked, is never suggested again: an approved one is
 * listed as approved, and a revoked one stays revoked until the user adds it.
 *
 * Nobody the unattended guards would always refuse is suggested (the user's
 * own addresses, machine senders), and only on an inbox an approval can be
 * given on now (autonomy-inboxes.ts): approving them would do nothing.
 */

import { db, prisma } from "../db.js";
import { SENT_EVIDENCE_WHERE } from "../judge/v3/relationship-loader.js";
import { loadOwnAddresses } from "../pim/coattendance/coattendance-store.js";
import { humanAuthored, soleRecipientMailbox } from "./auto-mode-sent-evidence.js";
import { listReplyInboxes } from "./autonomy-inboxes.js";
import { isMachineOrListMail } from "./unattended-reply-guards.js";

/// A contact is suggested after at least this many sends with it as the sole
/// To: one send can be a one-off (a cold reply), two is a correspondence.
export const SUGGEST_MIN_SENDS = 2;
/// ...at least this many of them provably human-written. An automatic
/// responder outside Klorn only ever replies, so it never earns this.
export const SUGGEST_MIN_AUTHORED = 1;

/** Newest sent rows read to build suggestions. */
export const SUGGESTION_SCAN_LIMIT = 2000;
/** Most suggestions returned. */
export const SUGGESTION_MAX = 50;

export interface Suggestion {
  inbox: string;
  address: string;
  sends: number;
  authored: number;
}

export interface SuggestionRow {
  gmailId: string;
  threadId: string | null;
  to: string;
  origin: string | null;
  inbox: string;
}

/** `${inbox}\0${address}`: the key `excluded` is built with. */
export function suggestionKey(inbox: string, address: string): string {
  return `${inbox}\u0000${address}`;
}

/**
 * Pure: suggestions from sent rows, minus any (inbox, address) in `excluded`
 * and any `canSuggest` refuses (before the cap, so they crowd nobody out).
 */
export function suggestionsFromSentRows(
  rows: readonly SuggestionRow[],
  excluded: ReadonlySet<string>,
  canSuggest: (inbox: string, address: string) => boolean = () => true,
): Suggestion[] {
  const byKey = new Map<string, Suggestion>();
  for (const row of rows) {
    const address = soleRecipientMailbox(row.to);
    if (!address) continue;
    const key = suggestionKey(row.inbox, address);
    if (excluded.has(key)) continue;
    const entry = byKey.get(key) ?? { inbox: row.inbox, address, sends: 0, authored: 0 };
    entry.sends += 1;
    if (humanAuthored(row)) entry.authored += 1;
    byKey.set(key, entry);
  }
  return [...byKey.values()]
    .filter((s) => s.sends >= SUGGEST_MIN_SENDS && s.authored >= SUGGEST_MIN_AUTHORED)
    .filter((s) => canSuggest(s.inbox, s.address))
    .sort((a, b) => b.sends - a.sends || a.address.localeCompare(b.address))
    .slice(0, SUGGESTION_MAX);
}

/** The user's suggestions. Read-only. */
export async function loadSuggestions(userId: string): Promise<Suggestion[]> {
  const [rows, grants, inboxes, own] = await Promise.all([
    db.sentMessage.findMany({
      where: { userId, ...SENT_EVIDENCE_WHERE },
      select: { gmailId: true, threadId: true, to: true, origin: true, inbox: true },
      orderBy: { sentAt: "desc" },
      take: SUGGESTION_SCAN_LIMIT,
    }),
    prisma.contactAutonomyGrant.findMany({
      where: { userId },
      select: { inbox: true, address: true },
    }),
    listReplyInboxes(userId),
    loadOwnAddresses(userId),
  ]);
  const excluded = new Set(grants.map((g) => suggestionKey(g.inbox, g.address)));
  const ready = new Set(inboxes.filter((i) => i.status === "ready").map((i) => i.inbox));
  return suggestionsFromSentRows(
    rows,
    excluded,
    (inbox, address) =>
      ready.has(inbox) && !own.has(address) && !isMachineOrListMail({ from: address }),
  );
}
