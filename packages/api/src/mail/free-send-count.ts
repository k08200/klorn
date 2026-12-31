/**
 * The daily limit on what a Free user sends themselves, as numbers only: how many
 * people were written to in the last 24 hours, and when there is room again. No
 * database here (free-send-limit.ts reads it).
 */

/** People (To, Cc and Bcc) a Free user may write to in any 24 hours. */
export const FREE_OWN_SEND_RECIPIENTS = 50;
export const FREE_SEND_WINDOW_MS = 24 * 60 * 60_000;

/** One mail that took room (FreeSendSlot). */
export interface SendSlot {
  id: string;
  recipients: number;
  heldSendId: string | null;
  createdAt: Date;
}

/** The held mail a slot belongs to (HeldSend). */
export interface HeldState {
  status: string;
  errorCode: string | null;
  completedAt: Date | null;
}

/**
 * How a held mail can end that certainly did not leave. SEND_FAILED and
 * OUTCOME_UNKNOWN are not here: the mail may have gone, so it counts.
 */
const NOT_SENT_CODES: ReadonlySet<string> = new Set([
  "RECEIPT_UNAVAILABLE",
  "UNSUPPORTED",
  "REFUSED",
  "INBOX_UNLINKED",
  "EMAIL_NOT_FOUND",
]);

function didNotLeave(held: HeldState): boolean {
  if (held.status === "CANCELLED") return true;
  return held.status === "FAILED" && NOT_SENT_CODES.has(held.errorCode ?? "");
}

/** When a mail counts from: one still waiting counts from now, one that left from then. */
function countedAt(slot: SendSlot, held: HeldState | undefined, now: Date): number {
  if (!held) return slot.createdAt.getTime();
  if (held.status === "HELD" || held.status === "SENDING") return now.getTime();
  return Math.max(slot.createdAt.getTime(), held.completedAt?.getTime() ?? 0);
}

export type RoomAnswer = { fits: true } | { fits: false; opensAt: Date };

/** Whether a mail to `recipients` people fits now, or the time from which it does. */
export function roomFor(
  recipients: number,
  slots: readonly SendSlot[],
  heldById: ReadonlyMap<string, HeldState>,
  now: Date,
): RoomAnswer {
  // Two tries of one request share a held mail: it is one mail, counted once.
  const mails = new Map<string, { recipients: number; at: number }>();
  for (const slot of slots) {
    const held = slot.heldSendId ? heldById.get(slot.heldSendId) : undefined;
    if (held && didNotLeave(held)) continue;
    const at = countedAt(slot, held, now);
    if (at <= now.getTime() - FREE_SEND_WINDOW_MS) continue;
    const key = slot.heldSendId ?? slot.id;
    const seen = mails.get(key);
    mails.set(key, {
      recipients: Math.max(slot.recipients, seen?.recipients ?? 0),
      at: Math.max(at, seen?.at ?? 0),
    });
  }
  const counted = [...mails.values()].sort((a, b) => a.at - b.at);
  let used = counted.reduce((sum, mail) => sum + mail.recipients, 0);
  if (used + recipients <= FREE_OWN_SEND_RECIPIENTS) return { fits: true };
  let opensAt = now.getTime() + FREE_SEND_WINDOW_MS;
  for (const mail of counted) {
    used -= mail.recipients;
    if (used + recipients <= FREE_OWN_SEND_RECIPIENTS) {
      opensAt = mail.at + FREE_SEND_WINDOW_MS;
      break;
    }
  }
  return { fits: false, opensAt: new Date(opensAt) };
}
