/**
 * A chat conversation's automatic title (chat-assistant.md §12 A5).
 *
 * Founder decision (2026-12-15): no model call — the title is the first 60
 * characters of the first question, whitespace collapsed to single spaces.
 * Set only while the conversation has no title, so a rename always wins.
 */

export const AUTO_TITLE_MAX_CHARS = 60;

/** The title a conversation gets from its first question. Counts code points, never splitting an emoji. */
export function autoTitle(firstQuestion: string): string {
  const flat = firstQuestion.replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, AUTO_TITLE_MAX_CHARS).join("").trimEnd();
}
