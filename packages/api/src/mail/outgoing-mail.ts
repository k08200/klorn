/**
 * Mail in a Gmail mailbox that never arrived there: the user's sent copies and
 * drafts. Klorn stores and judges what arrives, so these are not stored.
 *
 * Gmail's history list is asked for INBOX, but a live sync still returned a
 * SENT-only message (Klorn's own unattended reply, epic #1844). It was then
 * judged, shown as a queue item and read by the agent as received mail.
 *
 * Mail the user sends to themselves has SENT and INBOX: it did arrive.
 * Producers without Gmail labels (IMAP, Outlook, the Klorn mailbox) never
 * match.
 */
export function neverArrived(labels: readonly string[]): boolean {
  return !labels.includes("INBOX") && (labels.includes("SENT") || labels.includes("DRAFT"));
}
