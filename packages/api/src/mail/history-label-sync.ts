/**
 * Apply read/star/label changes made in Gmail to the stored rows, from the label
 * events on the history slice the per-minute sync already fetches.
 *
 * Before this, those changes were only picked up by reconcile's re-check, which
 * asked Gmail about the 500 most recent rows of every inbox every 30 minutes
 * (~24k requests a day per inbox, each one outbound traffic). The history slice
 * carries them for free and within a minute.
 */
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { GmailLabelEvent } from "./gmail-fetch.js";

/** A message's labels after its events, applied in history order. */
export function labelsAfterEvents(
  stored: readonly string[],
  events: readonly GmailLabelEvent[],
): string[] {
  return events.reduce<string[]>(
    (labels, event) => {
      if (event.labelIds) return [...event.labelIds];
      const removed = new Set(event.removed);
      const kept = labels.filter((label) => !removed.has(label));
      const added = event.added.filter((label) => !kept.includes(label));
      return [...kept, ...added];
    },
    [...stored],
  );
}

/** Whether the events leave `label` on the message, or null when none says. */
function lastSaid(label: string, events: readonly GmailLabelEvent[]): boolean | null {
  return events.reduce<boolean | null>((said, event) => {
    if (event.labelIds) return event.labelIds.includes(label);
    if (event.added.includes(label)) return true;
    if (event.removed.includes(label)) return false;
    return said;
  }, null);
}

type MessageState = { labels: string[]; isRead: boolean; isStarred: boolean };

/**
 * The row's state after its events. Read and star state change only when an
 * event says so: Klorn's own mark-read and star write isRead / isStarred without
 * touching labels (mail/gmail.ts), so a stored UNREAD label is not proof the
 * message is unread, and deriving the flags from the labels would undo them.
 */
export function stateAfterEvents(
  stored: MessageState,
  events: readonly GmailLabelEvent[],
): MessageState {
  const unread = lastSaid("UNREAD", events);
  const starred = lastSaid("STARRED", events);
  return {
    labels: labelsAfterEvents(stored.labels, events),
    isRead: unread === null ? stored.isRead : !unread,
    isStarred: starred === null ? stored.isStarred : starred,
  };
}

function sameLabelSet(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((label) => set.has(label));
}

function sameState(a: MessageState, b: MessageState): boolean {
  return a.isRead === b.isRead && a.isStarred === b.isStarred && sameLabelSet(a.labels, b.labels);
}

function eventsByMessage(events: readonly GmailLabelEvent[]): Map<string, GmailLabelEvent[]> {
  const grouped = new Map<string, GmailLabelEvent[]>();
  for (const event of events) {
    grouped.set(event.gmailId, [...(grouped.get(event.gmailId) ?? []), event]);
  }
  return grouped;
}

// A slice after a week offline can name thousands of messages; Postgres caps a
// statement at 65535 bind parameters, so read the rows in bounded chunks.
const ROW_READ_CHUNK = 1000;

async function storedRows(
  userId: string,
  linkedInboxAccountId: string | null,
  gmailIds: readonly string[],
): Promise<Array<MessageState & { id: string; gmailId: string }>> {
  const chunks: Array<Array<MessageState & { id: string; gmailId: string }>> = [];
  for (let i = 0; i < gmailIds.length; i += ROW_READ_CHUNK) {
    chunks.push(
      await prisma.emailMessage.findMany({
        where: {
          userId,
          linkedInboxAccountId,
          gmailId: { in: gmailIds.slice(i, i + ROW_READ_CHUNK) },
        },
        select: { id: true, gmailId: true, labels: true, isRead: true, isStarred: true },
      }),
    );
  }
  return chunks.flat();
}

/**
 * Write each stored row of this account whose labels, read or star state
 * changed. Returns the number of rows written.
 *
 * A message whose labels no longer include INBOX is left alone: reconcile
 * removes it and records the archive, as before (and a row without INBOX is
 * treated as outgoing mail elsewhere). One failed write does not stop the rest.
 */
export async function applyHistoryLabelEvents(
  userId: string,
  linkedInboxAccountId: string | null,
  events: readonly GmailLabelEvent[],
): Promise<number> {
  if (events.length === 0) return 0;
  const grouped = eventsByMessage(events);
  const rows = await storedRows(userId, linkedInboxAccountId, [...grouped.keys()]);

  let written = 0;
  for (const row of rows) {
    const next = stateAfterEvents(row, grouped.get(row.gmailId) ?? []);
    if (!next.labels.includes("INBOX") || sameState(row, next)) continue;
    try {
      await prisma.emailMessage.update({
        where: { id: row.id },
        data: next,
        select: { id: true },
      });
      written++;
    } catch (err) {
      logDbFailure("[EMAIL-SYNC] history label change not stored", err, {
        ids: { userId, gmailId: row.gmailId },
      });
      captureDbFailure("[EMAIL-SYNC] history label change not stored", err, {
        tags: { scope: "email.sync.history.labels" },
        extra: { userId, gmailId: row.gmailId },
      });
    }
  }
  return written;
}
