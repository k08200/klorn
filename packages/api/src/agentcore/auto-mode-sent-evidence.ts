/**
 * Sent-history evidence for unattended replies (#678, epic #1844).
 *
 * Since per-contact consent (epic #1844, "per-contact consent") this evidence
 * only SUGGESTS whom the user might approve (autonomy-suggestions.ts); it
 * never grants. A Sent-folder row has no record of who wrote it: out-of-office
 * replies, form acknowledgements and mail merges sit there too, so no rule over
 * it can stand in for the user's consent.
 *
 * What counts as evidence (each rule only removes evidence, never adds it):
 *  - `soleRecipientMailbox`: the send's To is exactly one plain ASCII mailbox
 *    (a reply-all or group mail is no evidence about any one of its recipients).
 *  - `humanAuthored`: Klorn saw the user send or approve it (origin "user" /
 *    "approved"), or the Sent-scan row started its own Gmail thread
 *    (threadId === gmailId; Gmail names a thread after its first message and
 *    assigns both ids itself). An automatic responder only ever replies.
 * Klorn's own unattended replies and unsubscribes are never evidence
 * (SENT_EVIDENCE_WHERE, judge/v3/relationship-loader.ts).
 */

import { splitAddressList } from "../mail/email-address.js";
import { normalizeGrantAddress } from "./autonomy-grants.js";

/** The one plain ASCII mailbox a send's To holds, lowercased; null otherwise. */
export function soleRecipientMailbox(to: string): string | null {
  const entries = splitAddressList(to);
  if (entries.length !== 1) return null;
  return normalizeGrantAddress(entries[0] ?? "");
}

/** Klorn saw a human write it, or it opened its own Gmail thread. */
export function humanAuthored(row: {
  gmailId: string;
  threadId: string | null;
  origin: string | null;
}): boolean {
  if (row.origin !== null) return true;
  return row.threadId !== null && row.threadId === row.gmailId;
}
