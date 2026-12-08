/**
 * The reversal proposal a receipt undo creates (routes/receipt.ts): a new
 * PendingAction named `undo_<tool>` for an action that already ran. It is the
 * only writer of the prefix; agent proposals are limited to the executable
 * tool registry (autonomous-agent.ts EXECUTABLE_TOOL_NAMES), which has no
 * `undo_` tool.
 *
 * Asking for and approving that reversal is free with the paywall on (founder
 * rule, launch audit 2026-12-05 A6): a FREE user can always take back what
 * Klorn did on their behalf. Every other proposal stays Pro to approve.
 *
 * The proposal carries the ORIGINAL action's toolArgs. Nothing executes an
 * `undo_` name today (agentcore/tool-executor.ts answers "Unknown function").
 * A future reversal handler must be a dedicated inverse per tool — never strip
 * the prefix and dispatch the original tool, or a FREE user could re-run a
 * paid action (a send) through this free path.
 */

const UNDO_TOOL_PREFIX = "undo_";

/** The tool name of the reversal proposal for an executed action. */
export function undoToolName(toolName: string): string {
  return `${UNDO_TOOL_PREFIX}${toolName}`;
}

/** Whether a PendingAction is a receipt undo's reversal proposal. */
export function isUndoProposal(toolName: string | null | undefined): boolean {
  return typeof toolName === "string" && toolName.startsWith(UNDO_TOOL_PREFIX);
}
