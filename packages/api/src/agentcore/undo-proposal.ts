/**
 * `undo_<tool>`: the name of the reversal proposal a receipt undo used to write
 * (routes/receipt.ts, before receipt undo ran its inverse directly —
 * agentcore/receipt-undo.ts). Nothing could ever execute one: the tool executor
 * has no `undo_` case and answered "Unknown function", so approving it failed
 * on every plan. Nothing writes the prefix any more; agent proposals are
 * limited to the executable tool registry (autonomous-agent.ts
 * EXECUTABLE_TOOL_NAMES), which has none.
 *
 * Rows written before that change can still be PENDING until they expire
 * (autonomous-agent-scheduler.ts). The approve route lets any plan reach the
 * handler for one (a FREE user is not shown a Pro wall for a card that cannot
 * run) and refuses it there with 410 UNDO_PROPOSAL_RETIRED, before anything is
 * claimed or executed (routes/chat-pending-actions.ts). Never strip the prefix
 * and dispatch the original tool: a FREE user could re-run a paid action (a
 * send) through that free path.
 */

const UNDO_TOOL_PREFIX = "undo_";

/** Whether a PendingAction is a retired receipt-undo reversal proposal. */
export function isUndoProposal(toolName: string | null | undefined): boolean {
  return typeof toolName === "string" && toolName.startsWith(UNDO_TOOL_PREFIX);
}
