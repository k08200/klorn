/**
 * `archive_email` / `delete_email`: mail tools the autonomous agent was told it
 * had, though none ever existed. They sat in the risk table (agent-logic.ts)
 * and the AUTO prompt (autonomous-agent.ts) only: no tool definition (ALL_TOOLS)
 * and no executor case (tool-executor.ts answers "Unknown function"). Before
 * the agent ran only the tools it offered (#1879), an AUTO call to one became
 * a HIGH-risk PendingAction that could never run; approving it dead-lettered.
 *
 * Removed as agent capabilities in mail-cleanup PR8
 * (docs/design/mail-cleanup-actions.md). A model-proposed mail action goes
 * through a chat confirm card (PR6, decision 6), free on every plan
 * (decision 12); a PendingAction approve is Pro-gated, so wiring these to it
 * would put mail cleanup behind the paywall.
 *
 * They stay HIGH in the risk table: getToolRisk answers undefined for an
 * unclassified name, which some readers treat as read-only. Stored rows are
 * left as they are; the approve route lets any plan reach the handler for one
 * and refuses it there (410 AGENT_MAIL_TOOL_RETIRED) before anything is claimed
 * or run (routes/chat-pending-actions.ts).
 */

export const RETIRED_AGENT_MAIL_TOOLS: ReadonlySet<string> = new Set([
  "archive_email",
  "delete_email",
]);

/** Whether a PendingAction names a retired agent mail tool. */
export function isRetiredAgentMailTool(toolName: string | null | undefined): boolean {
  return typeof toolName === "string" && RETIRED_AGENT_MAIL_TOOLS.has(toolName);
}
