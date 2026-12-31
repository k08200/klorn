import { repliesWait } from "../app/email/[id]/reply-text";
import { composeDraftsWait } from "../components/mail/compose-draft-store";
import { forwardDraftsWait } from "../components/mail/forward-draft-store";
import { chatWordsWait } from "./chat-turn-store";

/**
 * Words or files somebody wrote, closed and has not sent. They live in memory
 * only, so loading the page again loses them although no field shows them: an
 * update asks here before it does (components/use-app-update.ts). Klorn's own
 * untouched draft does not count; it can be drafted again.
 */
const elsewhere = new Set<() => boolean>();

/** For words kept inside a component; call the result when it goes away. */
export function alsoUnsent(waits: () => boolean): () => void {
  elsewhere.add(waits);
  return () => {
    elsewhere.delete(waits);
  };
}

export function keptUnsent(): boolean {
  return (
    composeDraftsWait() ||
    forwardDraftsWait() ||
    repliesWait() ||
    chatWordsWait() ||
    [...elsewhere].some((waits) => waits())
  );
}
