/**
 * Which MCP tools say they change nothing (`readOnlyHint`). ChatGPT treats a
 * tool without the hint as a write, so a read tool without it can be refused or
 * need confirming each time. A hint on a tool that does change something would
 * skip that check, so this uses the real registry.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { isReadOnlyTool, MCP_WRITE_TOOL_NAMES, mcpToolDefs } from "../mcp/tool-gate.js";

const names = () => mcpToolDefs("ENTERPRISE", "read_write").map((tool) => tool.function.name);

beforeEach(() => {
  vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isReadOnlyTool", () => {
  // sender_context stores a summary, generate_briefing may post a notification
  // and team_availability (listed only in team mode) writes to an audit log.
  const STORES_OR_SENDS = ["generate_briefing", "sender_context", "team_availability"];

  it("covers every read tool except the ones that store or send something", () => {
    const unhinted = names().filter((name) => !isReadOnlyTool(name));
    expect(unhinted.filter((name) => !MCP_WRITE_TOOL_NAMES.has(name)).sort()).toEqual(
      STORES_OR_SENDS.filter((name) => names().includes(name)),
    );
  });

  it("is false for every write tool, and for a tool it does not know", () => {
    const others = ["send_email", "create_event", "constructor", ...STORES_OR_SENDS];
    for (const name of [...MCP_WRITE_TOOL_NAMES, ...others]) {
      expect(isReadOnlyTool(name), name).toBe(false);
    }
  });
});
