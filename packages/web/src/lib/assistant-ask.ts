/**
 * Hand a question to the global assistant dock (productization plan P6).
 * Today's ask box does not own a chat: it opens the dock that is already
 * mounted on every app surface, with the text in its composer. Nothing is sent
 * until the user sends it there, so asking costs no model call by itself.
 */

import type { AssistantContext } from "./chat-context";

export const ASSISTANT_ASK_EVENT = "klorn:assistant-ask";

export interface AssistantAskDetail {
  text: string;
  /**
   * What the question is about. The panel shows its screen's own; a phone's
   * Assistant is another page, so there it goes along with the words.
   */
  context?: AssistantContext | null;
}

export function askAssistant(text: string, context?: AssistantContext | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<AssistantAskDetail>(ASSISTANT_ASK_EVENT, { detail: { text, context } }),
  );
}

/** Open the dock without a question (the phone reader's top-bar button). */
export const ASSISTANT_OPEN_EVENT = "klorn:assistant-open";

export function openAssistant(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(ASSISTANT_OPEN_EVENT));
}
