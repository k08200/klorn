/**
 * Whether an agent run has anything new to think about (#2119).
 *
 * A run's inputs are a set of keys, one per fact: a mail, a task with its due
 * state, an event with how near it is, a reminder, a user decision. A run is
 * worth a model call only when a key appears that the last completed run did
 * not have. A fact going away (mail read, task done, meeting started) is
 * nothing to act on. The clock, "minutes ago" text and the agent's own log are
 * not keys, or every run would look new.
 *
 * Kept in memory: a restart costs each user one extra run.
 */

import { createHash } from "node:crypto";
import { featureOpenTo } from "../config.js";

/** AGENT_SKIP_UNCHANGED_ENABLED: OFF by default; true or cohort. Read per call. */
export const AGENT_SKIP_UNCHANGED_FLAGS = ["AGENT_SKIP_UNCHANGED_ENABLED"] as const;

export function agentSkipUnchangedOpenTo(userId: string): boolean {
  return featureOpenTo(userId, AGENT_SKIP_UNCHANGED_FLAGS);
}

/** A key for one fact. Hashed, so no mail or note text is kept. */
export function inputKey(kind: string, ...parts: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify([kind, ...parts]))
    .digest("base64url");
}

/** One key per line of a prompt block, so reordering it is not a change. */
export function lineKeys(kind: string, text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => inputKey(kind, line));
}

const analyzed = new Map<string, ReadonlySet<string>>();

/**
 * True when the last completed run already saw every key. The set then shrinks
 * to what is there now, so a fact that goes away and comes back counts as new.
 */
export function nothingNew(userId: string, keys: readonly string[]): boolean {
  const last = analyzed.get(userId);
  if (!last || keys.some((key) => !last.has(key))) return false;
  analyzed.set(userId, new Set(keys));
  return true;
}

/** A tool result that reports a failure ({"error": …} at the top level). */
export function isToolError(result: string): boolean {
  try {
    const parsed: unknown = JSON.parse(result);
    return (
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "error" in parsed
    );
  } catch {
    return false;
  }
}

/** Call only when the run completed: a failed run must be tried again. */
export function rememberAnalyzed(userId: string, keys: readonly string[]): void {
  analyzed.set(userId, new Set(keys));
}
