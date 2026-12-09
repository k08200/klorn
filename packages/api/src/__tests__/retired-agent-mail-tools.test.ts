/**
 * `archive_email` / `delete_email` are names in the agent's risk table with no
 * tool definition and no executor case (mail-cleanup PR8). They stay HIGH so a
 * caller that reads an unclassified name as read-only can't be fooled by a
 * stored row. A new risk-table entry without a tool behind it fails here
 * instead of silently becoming a prompt promise nothing can keep.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {}, db: {} }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { getToolRisk, TOOL_RISK_LEVELS } from "../agentcore/agent-logic.js";
import {
  isRetiredAgentMailTool,
  RETIRED_AGENT_MAIL_TOOLS,
} from "../agentcore/retired-agent-mail-tools.js";
import { ALL_TOOLS, executeToolCall } from "../agentcore/tool-executor.js";

const DEFINED = new Set(ALL_TOOLS.map((tool) => tool.function.name));

describe("retired agent mail tools", () => {
  it("names exactly archive_email and delete_email", () => {
    expect([...RETIRED_AGENT_MAIL_TOOLS].sort()).toEqual(["archive_email", "delete_email"]);
    expect(isRetiredAgentMailTool("archive_email")).toBe(true);
    expect(isRetiredAgentMailTool("delete_email")).toBe(true);
  });

  it("is false for every other name, and for a missing one", () => {
    for (const name of ["send_email", "delete_event", "mark_read", "undo_archive_email", ""]) {
      expect(isRetiredAgentMailTool(name), name).toBe(false);
    }
    expect(isRetiredAgentMailTool(null)).toBe(false);
    expect(isRetiredAgentMailTool(undefined)).toBe(false);
  });

  it("has no tool definition, so no run can offer or execute it", () => {
    for (const name of RETIRED_AGENT_MAIL_TOOLS) expect(DEFINED.has(name), name).toBe(false);
  });

  it("has no executor case: a direct call answers Unknown function and touches nothing", async () => {
    // db is mocked as {}: any read or write would throw and come back classified.
    for (const name of RETIRED_AGENT_MAIL_TOOLS) {
      const result = JSON.parse(await executeToolCall("user-1", name, { email_id: "msg-1" }));
      expect(result, name).toEqual({ error: `Unknown function: ${name}` });
    }
  });

  it("stays HIGH in the risk table: a stored row never reads as read-only", () => {
    for (const name of RETIRED_AGENT_MAIL_TOOLS) expect(getToolRisk(name), name).toBe("HIGH");
  });

  it("are, with record_skill, the only risk-table names without a tool definition", () => {
    // record_skill is not offered to the model either, but it has an executor
    // case (tool-executor.ts) and its proposals come from the skill recorder
    // (skill-recorder.ts). Any other name here would be a promise to the model
    // that nothing keeps.
    const undefinedRisky = [...TOOL_RISK_LEVELS.keys()].filter((name) => !DEFINED.has(name));
    expect(undefinedRisky.sort()).toEqual(["archive_email", "delete_email", "record_skill"]);
  });
});
