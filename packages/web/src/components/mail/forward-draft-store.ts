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
}

export const EMPTY_FORWARD: ForwardDraft = { to: "", cc: "", note: "", leftOut: [] };

const kept = new Map<string, ForwardDraft>();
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
}

/** Undo, or a send the mailbox refused: the text comes back, and its sheet with it. */
export function restoreForwardDraft(emailId: string, draft: ForwardDraft): void {
  kept.set(emailId, draft);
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

/** Drop everything (sign-out, tests). */
export function resetForwardDrafts(): void {
  kept.clear();
  reopen.clear();
}
