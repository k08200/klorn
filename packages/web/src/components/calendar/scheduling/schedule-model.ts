/**
 * Schedule panel model (calendar.md §6 SchedulingPanel, SCHEDULING_PANEL): the
 * times a MEETING mail proposes, each quoted from the mail and checked against
 * the user's calendar. "Use this time" opens the event composer prefilled —
 * nothing is saved or sent until the user saves (a lane is a classification,
 * never an action). Pure, pinned by the api package's vitest.
 */

import type { SchedulingProposal, SchedulingSlot } from "@klorn/contract";
import { type ComposerDraft, draftForSpan } from "../composer/composer-model";

/** The i18n key of a slot's status line for the user. */
export function mineStatusKey(slot: SchedulingSlot): string {
  return slot.mine.status === "free"
    ? "calendar.v2.schedule.freeForYou"
    : "calendar.v2.schedule.conflicts";
}

/** The i18n key of the sender's side; null when there is nothing to say. */
export function senderStatusKey(slot: SchedulingSlot): string {
  switch (slot.sender.status) {
    case "free":
      return "calendar.v2.schedule.senderFree";
    case "busy":
      return "calendar.v2.schedule.senderBusy";
    default:
      return "calendar.v2.schedule.senderUnknown";
  }
}

/** The i18n key that asks about wording with a day or a time missing. */
export function unresolvedKey(
  question: SchedulingProposal["unresolved"][number]["question"],
): string {
  return `calendar.v2.schedule.ask.${question}`;
}

/**
 * The composer draft for "Use this time": the slot's span in the proposal's
 * zone, the mail as source (its inbox account picks the calendar on the
 * server — multi-inbox), the calendar the server named as default, the sender
 * as a guest (invitations still OFF until the user turns them on), and the
 * sentence the time came from, verbatim.
 */
export function draftForSlot(
  proposal: SchedulingProposal,
  slot: SchedulingSlot,
  title: string,
): ComposerDraft {
  return draftForSpan(new Date(slot.start), new Date(slot.end), proposal.timeZone, {
    title,
    sourceEmailId: proposal.emailId,
    calendarRef: proposal.calendarFallback ? null : proposal.defaultRef,
    guests: proposal.senderEmail ? [proposal.senderEmail.toLowerCase()] : [],
    sendInvites: false,
    quote: slot.quote || null,
  });
}

/** Free slots first, then by time; the order the panel lists them in. */
export function orderedSlots(slots: readonly SchedulingSlot[]): SchedulingSlot[] {
  return [...slots].sort(
    (a, b) =>
      Number(a.mine.status !== "free") - Number(b.mine.status !== "free") ||
      new Date(a.start).getTime() - new Date(b.start).getTime(),
  );
}

/** A title for the draft from the mail subject: "Re:/Fwd:" prefixes dropped. */
export function titleFromSubject(subject: string | null | undefined): string {
  return (subject ?? "").replace(/^\s*((re|fw|fwd|aw|wg|답장|회신|전달)\s*:\s*)+/i, "").trim();
}
