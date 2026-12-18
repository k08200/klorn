/**
 * Whether a stored / returned chat `eventDraft` is an edit or delete card
 * (S6, agentcore/chat-engine.ts EventChangeDraft) rather than a create draft.
 * Import-free, so the routes that gate the card per client can read it
 * without loading the engine (their tests mock chat-engine.js).
 */
export function isChangeCardValue(draft: unknown): boolean {
  if (typeof draft !== "object" || draft === null || !("kind" in draft)) return false;
  const kind = (draft as { kind: unknown }).kind;
  return kind === "update" || kind === "delete";
}
