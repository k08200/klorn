/**
 * The text of a reply, and whose it is. The reader opens an empty reply to
 * write in; Klorn's draft and a suggestion fill the same box. Text the person
 * typed (or a draft they changed) is theirs: nothing replaces it unless they
 * say so.
 *
 * Pure but for the small in-memory store at the end — no React, no DOM — so
 * the api vitest suite pins it (packages/api/src/__tests__/web-reply-text.test.ts).
 */

import type { ReplyDraft } from "./types";

/** The person's own text in this reply; null when there is none to lose. */
export function typedText(draft: ReplyDraft | null): string | null {
  if (!draft?.body.trim() || draft.body === draft.filledBody) return null;
  return draft.body;
}

/** Klorn's text goes in; the address, the subject and whatever else was chosen stay. */
export function fillReply(
  open: ReplyDraft | null,
  filled: Omit<ReplyDraft, "filledBody">,
): ReplyDraft {
  return {
    ...open,
    ...filled,
    to: open?.to.trim() ? open.to : filled.to,
    subject: open?.subject.trim() ? open.subject : filled.subject,
    filledBody: filled.body,
  };
}

/** How many unsent replies are remembered; the oldest goes first. */
export const KEPT_REPLIES = 20;

/**
 * Unsent replies by mail, for as long as the app stays open: opening another
 * mail and coming back finds the text again. In memory only — mail text is not
 * written to the browser's storage. Files are big, so only one reply holds them:
 * the last one that has any. The others keep their text and say the files are gone.
 */
const kept = new Map<string, ReplyDraft>();

export function keepReply(emailId: string, draft: ReplyDraft | null): void {
  kept.delete(emailId);
  if (!draft) return;
  if (draft.files?.length) {
    for (const [id, other] of kept) {
      if (other.files?.length) kept.set(id, { ...other, files: undefined, filesDropped: true });
    }
  }
  kept.set(emailId, draft);
  const oldest = kept.keys().next().value;
  if (kept.size > KEPT_REPLIES && oldest !== undefined) kept.delete(oldest);
}

export function keptReply(emailId: string): ReplyDraft | null {
  return kept.get(emailId) ?? null;
}
