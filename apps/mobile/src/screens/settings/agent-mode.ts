/** Agent mode's values and words. The server's names are agentcore/agent-mode.ts. */
import type { MessageKey } from "../../i18n";

/** From least to most done without asking. */
export const AGENT_MODES = ["SHADOW", "SUGGEST", "AUTO"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

/** Read as the server reads it: anything it does not know is SUGGEST. */
export function agentModeOf(value: unknown): AgentMode {
  return AGENT_MODES.find((mode) => mode === value) ?? "SUGGEST";
}

/** The most an organization allows its members (org/ceilings.ts); null = no limit. */
export function agentCap(value: unknown): "OFF" | "SHADOW" | "SUGGEST" | null {
  return value === "OFF" || value === "SHADOW" || value === "SUGGEST" ? value : null;
}

export const AGENT_MODE_TEXT: Record<AgentMode, { name: MessageKey; does: MessageKey }> = {
  SHADOW: { name: "agent.mode.shadow", does: "agent.mode.shadow.does" },
  SUGGEST: { name: "agent.mode.suggest", does: "agent.mode.suggest.does" },
  AUTO: { name: "agent.mode.auto", does: "agent.mode.auto.does" },
};
