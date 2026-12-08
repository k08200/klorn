/**
 * Floor refusals of an unattended reply that are certain: thrown before any
 * provider was touched, so nothing left the mailbox. Kept apart from
 * auto-reply-send.ts so the sweep can tell them apart without importing the
 * send path.
 */

/**
 * The floor refused the send before anything reached a provider: certainly
 * not sent. A caller's failure record must never say "could not be confirmed"
 * (that would send the user to their Sent folder for nothing).
 */
export class AutoReplyRefusedError extends Error {}

/**
 * The consent an unattended send relied on no longer holds at the floor
 * (revoked, expired, account swapped, rule edited or disabled during the
 * draft). Certainly not sent.
 */
export class AutoReplyConsentWithdrawnError extends AutoReplyRefusedError {
  constructor() {
    super("auto-reply consent no longer holds");
    this.name = "AutoReplyConsentWithdrawnError";
  }
}

/**
 * The conversation already had its one unattended reply in the last 24h, or
 * has no conversation id to limit by (unattended-thread-slot.ts). Certainly
 * not sent. An expected outcome, not a failure: the caller records it hidden
 * and reports nothing.
 */
export class AutoReplyThreadSlotError extends AutoReplyRefusedError {
  constructor(public readonly reason: "held" | "thread-unknown") {
    super(`auto-reply thread slot not available (${reason})`);
    this.name = "AutoReplyThreadSlotError";
  }
}

/**
 * The user's to-do behind "I'll get back to you" could not be saved, so the
 * reply that says it was not sent (rule 11: that line only with a saved to-do).
 * Certainly not sent: the send was never attempted.
 */
export class FollowUpNotSavedError extends AutoReplyRefusedError {
  constructor() {
    super("follow-up to-do not saved; reply not sent");
    this.name = "FollowUpNotSavedError";
  }
}
