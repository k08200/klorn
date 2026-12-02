/**
 * Calendar changes run only for an action the user approved (agent-logic.ts
 * APPROVAL_REQUIRED_TOOLS, checked inside tool-executor.ts). These guards fail
 * when a new calendar-writing tool is added without joining that set, or when
 * a tool needing per-action approval becomes pre-approvable.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_REQUIRED_TOOLS,
  PRE_APPROVABLE_TOOLS,
  TOOL_RISK_LEVELS,
} from "../agentcore/agent-logic.js";
import { isFloorAction } from "../judge/attention-floor.js";

const EXECUTOR = readFileSync(new URL("../agentcore/tool-executor.ts", import.meta.url), "utf8");

/** Calls in the executor that change a calendar (pim/calendar.ts writers). */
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
    const firstCase = EXECUTOR.search(CASE_LABEL);

    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(firstCase);
  });

  it("no tool needing per-action approval, no send and no HIGH-risk tool is pre-approvable", () => {
    for (const tool of PRE_APPROVABLE_TOOLS) {
      expect(APPROVAL_REQUIRED_TOOLS.has(tool)).toBe(false);
      expect(isFloorAction(tool)).toBe(false);
      expect(tool).not.toBe("send_email");
      expect(TOOL_RISK_LEVELS.get(tool)).not.toBe("HIGH");
    }
  });
});
