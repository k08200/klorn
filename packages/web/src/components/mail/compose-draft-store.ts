/**
 * New mails that were closed before they were sent (#2114). Compose writes the
 * open mail here on every change, so Escape, Close or a trip to the reader
 * keeps it and the next compose starts from it. In memory for the life of the
 * tab only: mail text is never written to browser storage, and sign-out drops
 * it (lib/logout-cleanup.ts).
 *
 * More than one can wait: an undone send comes back on top of a mail that was
 * already kept instead of replacing it. The newest one opens first.
 */

export interface ComposeDraft {
  /** The account it is sent from; null = not chosen. */
  from: string | null;
  /** The account it was written with, once another one had to take its place. */
  writtenFrom?: string | null;
  to: string;
  subject: string;
  body: string;
  files: File[];
  /** From here on only in a mail that could not be sent (lib/unsent-mail.ts). */
  cc?: string;
  bcc?: string;
  /** The mail it answers. */
  answers?: string;
  /** Names of the files it had: to be added again. */
  filesLost?: readonly string[];
  unsentId?: string;
  /** It never left this page: closing it is enough to let the kept copy go. */
  refused?: boolean;
}

export interface KeptDraft {
  id: number;
  draft: ComposeDraft;
}

const EMPTY: ComposeDraft = { from: null, to: "", subject: "", body: "", files: [] };

let kept: readonly KeptDraft[] = [];
/** Mails whose send request is running: kept in case it fails, never reopened meanwhile. */
let sending: ReadonlySet<number> = new Set();
let lastId = 0;

/** Something the user would miss. A From alone is only the default. */
export function hasContent(draft: ComposeDraft): boolean {
  return (
    draft.to.trim() !== "" ||
    draft.subject.trim() !== "" ||
    draft.body.trim() !== "" ||
    draft.files.length > 0
  );
}

/**
 * What compose opens with: the newest kept mail, else an empty one under a new
 * id. A mail that is being sent is passed over, so it cannot be sent twice.
 */
export function openComposeDraft(): KeptDraft {
  const newest = kept.filter((k) => !sending.has(k.id)).at(-1);
  if (newest) return newest;
  lastId += 1;
  return { id: lastId, draft: EMPTY };
}

/** Keep the mail as it stands now; an emptied one is forgotten. */
export function keepComposeDraft(id: number, draft: ComposeDraft): void {
  if (!hasContent(draft)) {
    forgetComposeDraft(id);
    return;
  }
  const entry = { id, draft };
  kept = kept.some((k) => k.id === id)
    ? kept.map((k) => (k.id === id ? entry : k))
    : [...kept, entry];
}

/** A mail from Home opens next. One that is open already comes back as it was left. */
export function openUnsentDraft(draft: ComposeDraft): void {
  const known = kept.find((k) => k.draft.unsentId === draft.unsentId);
  if (known) kept = [...kept.filter((k) => k !== known), known];
  else {
    lastId += 1;
    keepComposeDraft(lastId, draft);
  }
}

/** Call with true before the send request starts, with false when it failed. */
export function markComposeDraftSending(id: number, on: boolean): void {
  const next = new Set(sending);
  if (on) next.add(id);
  else next.delete(id);
  sending = next;
}

/** The mail was sent or discarded. */
export function forgetComposeDraft(id: number): void {
  markComposeDraftSending(id, false);
  kept = kept.filter((k) => k.id !== id);
}

/** A new mail is kept. One on its way counts too: its send can still fail. */
export const composeDraftsWait = (): boolean => kept.length > 0;

/** Drop everything (sign-out, tests). */
export function resetComposeDrafts(): void {
  kept = [];
  sending = new Set();
}
