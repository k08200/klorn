/**
 * Forwards that were closed, undone or refused before they left. In memory for
 * the life of the tab only, one per mail: mail text is never written to browser
 * storage, and sign-out drops it (lib/logout-cleanup.ts). Opening Forward on the
 * same mail starts from what is kept here.
 */

export interface ForwardDraft {
  to: string;
  cc: string;
  note: string;
  /** The attachments left out, by id; every other one goes along. */
  leftOut: readonly string[];
  /** The mail on Home these words come from (lib/unsent-mail.ts). */
  unsentId?: string;
  /** It came back here because it was refused. */
  refused?: boolean;
}

export const EMPTY_FORWARD: ForwardDraft = { to: "", cc: "", note: "", leftOut: [] };

const kept = new Map<string, ForwardDraft>();
/** The id each mail's next forward is sent under; see forwardRequestId. */
const requestIds = new Map<string, string>();
/** Mails whose taken-back forward should be on screen again. */
const reopen = new Set<string>();
const listeners = new Set<() => void>();

export function forwardDraft(emailId: string): ForwardDraft {
  return kept.get(emailId) ?? EMPTY_FORWARD;
}

export function keepForwardDraft(emailId: string, draft: ForwardDraft): void {
  kept.set(emailId, draft);
}

export function forgetForwardDraft(emailId: string): void {
  kept.delete(emailId);
  requestIds.delete(emailId);
}

/**
 * The id a forward of this mail is sent under: the same one until the server's
 * answer is known, so that sending again after a lost answer is one mail, not two.
 * (getRandomValues, not randomUUID: that one is missing on a plain-http address.)
 */
export function forwardRequestId(emailId: string): string {
  const known = requestIds.get(emailId);
  if (known) return known;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  requestIds.set(emailId, id);
  return id;
}

/** The next Send is a new mail: the user was told to look in Sent first. */
export function renewForwardRequest(emailId: string): void {
  requestIds.delete(emailId);
}

/** Undo, or a send the mailbox refused: the text comes back, and its sheet with it. */
export function restoreForwardDraft(emailId: string, draft: ForwardDraft): void {
  kept.set(emailId, draft);
  // The first one was taken back or refused; its id would answer with that one.
  requestIds.delete(emailId);
  reopen.add(emailId);
  for (const listener of listeners) listener();
}

/** True once per restore: the mail's reader opens the sheet on it, now or on its next visit. */
export function takeForwardReopen(emailId: string): boolean {
  return reopen.delete(emailId);
}

export function subscribeForwardReopen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Somebody wrote in a forward that has not left. */
export const forwardDraftsWait = (): boolean =>
  [...kept.values()].some(({ to, cc, note }) => `${to}${cc}${note}`.trim() !== "");

/** Drop everything (sign-out, tests). */
export function resetForwardDrafts(): void {
  kept.clear();
  requestIds.clear();
  reopen.clear();
}
