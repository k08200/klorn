/**
 * The world-anchored grant for auto-mode unattended replies (#678, epic #1844).
 *
 * Evidence that the USER corresponds with this address, from rows the model
 * cannot author: the user's own sends in Klorn, sends they approved, and sends
 * seen only by the Sent-folder scan (SENT_EVIDENCE_WHERE). Klorn's unattended
 * replies and mailto unsubscribes never count. The judge's scores (confidence,
 * senderTrust, ...) are the model grading itself and must never be what lets a
 * reply leave.
 *
 * What counts (each rule only removes evidence, never adds it):
 *  - `sends`: sends whose To is exactly this one mailbox (soleRecipient). A
 *    reply-all or group mail does not count: a third party who added someone
 *    to a thread must not hand them evidence. Cc/Bcc never count. Exact
 *    mailbox match after a case-insensitive LIKE prefilter, so look-alikes
 *    such as "notjane@" or "jane@example.com.evil" never count.
 *  - `authored`: of those, the ones a human provably wrote. Klorn saw the user
 *    send or approve it ("user", "approved"), or it is a Sent-scan row that
 *    started its own Gmail thread (threadId === gmailId: Gmail names a thread
 *    after its first message, and assigns both ids itself).
 *
 * Why `authored`: a Sent-scan row has no record of who wrote it. An automatic
 * responder outside Klorn (Gmail canned-reply filters, out-of-office,
 * helpdesk tools) answers every mail an attacker sends, as sole recipient, in
 * the attacker's thread. Timing cannot tell those apart (the inbound Date
 * header is the sender's, Reply-To moves the recipient, archived mail leaves
 * the mirror), but a responder never STARTS a thread. Non-Gmail sends carry no
 * threadId and are never `authored` from the scan alone.
 *
 * The 300-row cap applies before the exact match, so a user with hundreds of
 * sends to look-alike addresses could get a false "no": that fails closed (no
 * reply), never open. Errors propagate: the sweep treats a failed lookup as
 * "unknown" and sends nothing.
 */

import { db } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { senderMailbox } from "../judge/v3/relationship.js";
import { SENT_EVIDENCE_WHERE, SENT_SCAN_LIMIT } from "../judge/v3/relationship-loader.js";
import { splitAddressList } from "../mail/email-address.js";

export interface SentEvidence {
  /** Sends to exactly this mailbox. */
  sends: number;
  /** Of those, sends a human provably wrote. */
  authored: number;
}

interface EvidenceRow {
  gmailId: string;
  threadId: string | null;
  to: string;
  origin: string | null;
}

/** The send's To holds exactly one mailbox, and it is `mailbox`. */
function soleRecipient(row: Pick<EvidenceRow, "to">, mailbox: string): boolean {
  const entries = splitAddressList(row.to);
  return entries.length === 1 && senderMailbox(entries[0] ?? "") === mailbox;
}

/** Klorn saw a human write it, or it opened its own Gmail thread. */
function humanAuthored(row: EvidenceRow): boolean {
  if (row.origin !== null) return true;
  return row.threadId !== null && row.threadId === row.gmailId;
}

/**
 * The user's sent evidence for `address`, within the newest SENT_SCAN_LIMIT
 * matching sent rows; null when `address` is not a plain mailbox (unknown).
 */
export async function countUserSendsTo(
  userId: string,
  address: string,
): Promise<SentEvidence | null> {
  const mailbox = senderMailbox(address);
  if (!mailbox) return null;
  const rows: EvidenceRow[] = await db.sentMessage.findMany({
    where: {
      userId,
      to: { contains: escapeLikePattern(mailbox), mode: "insensitive" },
      ...SENT_EVIDENCE_WHERE,
    },
    select: { gmailId: true, threadId: true, to: true, origin: true },
    orderBy: { sentAt: "desc" },
    take: SENT_SCAN_LIMIT,
  });
  const direct = rows.filter((row) => soleRecipient(row, mailbox));
  return { sends: direct.length, authored: direct.filter(humanAuthored).length };
}
