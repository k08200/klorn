/**
 * Calendar changes run only for an action the user approved (agent-logic.ts
 * APPROVAL_REQUIRED_TOOLS, checked inside tool-executor.ts). These guards fail
 * when a new calendar-writing tool is added without joining that set, or when
 * a tool needing per-action approval becomes pre-approvable.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_REQUIRED_TOOLS,
  PRE_APPROVABLE_TOOLS,
  TOOL_RISK_LEVELS,
} from "../agentcore/agent-logic.js";
import { isFloorAction } from "../judge/attention-floor.js";

const EXECUTOR = readFileSync(new URL("../agentcore/tool-executor.ts", import.meta.url), "utf8");
const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Every non-test source file under src/, as [path relative to src, text]. */
function sourceFiles(dir: string = SRC): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry): [string, string][] => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return [];
    return [[relative(SRC, path), readFileSync(path, "utf8")]];
  });
}

/** Files that call `pattern`, by path relative to src. */
function filesCalling(pattern: RegExp): string[] {
  return sourceFiles()
    .filter(([, text]) => pattern.test(text))
    .map(([path]) => path)
    .sort();
}

/**
 * Calls in the executor that change a calendar (pim/calendar.ts writers). A
 * tripwire, not a parser: a call is credited to the nearest `case` above it, so
 * a nested switch or fall-through labels can mislead it. The two source-wide
 * guards below catch a write that does not go through these names at all.
 */
const CALENDAR_WRITE_CALL = /\b(?:createEvent|updateEvent|deleteEvent)\(/g;
const CASE_LABEL = /case "([a-z_]+)":/g;

/** The `case "…":` label a source offset falls under (the nearest one before it). */
function caseAt(offset: number): string | null {
  let label: string | null = null;
  for (const match of EXECUTOR.matchAll(CASE_LABEL)) {
    if ((match.index ?? 0) > offset) break;
    label = match[1];
  }
  return label;
}

describe("calendar changes need per-action approval", () => {
  it("every executor case that writes a calendar is in APPROVAL_REQUIRED_TOOLS", () => {
    const writers = [...EXECUTOR.matchAll(CALENDAR_WRITE_CALL)].map((m) => caseAt(m.index ?? 0));

    expect(writers.length).toBeGreaterThan(0);
    for (const tool of writers) {
      expect(tool).not.toBeNull();
      expect(APPROVAL_REQUIRED_TOOLS.has(tool as string)).toBe(true);
    }
  });

  it("the executor checks the approval before its switch, for every member", () => {
    const check = EXECUTOR.indexOf("APPROVAL_REQUIRED_TOOLS.has(functionName)");
    const dispatch = EXECUTOR.indexOf("switch (functionName)");

    expect(check).toBeGreaterThan(0);
    expect(dispatch).toBeGreaterThan(check);
  });

  it("no tool needing per-action approval, no send and no HIGH-risk tool is pre-approvable", () => {
    for (const tool of PRE_APPROVABLE_TOOLS) {
      expect(APPROVAL_REQUIRED_TOOLS.has(tool)).toBe(false);
      expect(isFloorAction(tool)).toBe(false);
      expect(tool).not.toBe("send_email");
      expect(TOOL_RISK_LEVELS.get(tool)).not.toBe("HIGH");
    }
  });

  it("only pim/calendar.ts and the providers write to a calendar provider", () => {
    // A session's write methods, and the Google API's own event writes.
    const providerWrites = filesCalling(
      /\bsession\.(?:createEvent|updateEvent|deleteEvent)\(|\bevents\.(?:insert|patch|update|delete|move|import|quickAdd)\(/,
    );

    expect(providerWrites).toEqual(["pim/calendar-providers/google.ts", "pim/calendar.ts"]);
  });

  it("pim/calendar.ts's writers are called only by the executor (approval checked) and the user's own routes", () => {
    // A new caller must either go through the executor's approval check or be
    // a route where the user acts on that one event. Add it here only then.
    const callers = filesCalling(
      /import\s*\{[^}]*\b(?:createEvent|updateEvent|deleteEvent)\b[^}]*\}\s*from\s*"[./]*\/?pim\/calendar\.js"/,
    );

    expect(callers).toEqual(["agentcore/tool-executor.ts", "routes/calendar.ts"]);
  });
});
