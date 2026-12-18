/** S1 (R1): get_current_time answers in the user's zone, not a fixed KST. */
import { describe, expect, it, vi } from "vitest";

const zone = { value: "America/Los_Angeles" };
vi.mock("../db.js", () => ({
  prisma: {
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: zone.value })) },
  },
  db: {},
}));
vi.mock("../mail/gmail.js", () => ({ GMAIL_TOOLS: [] }));
vi.mock("../pim/calendar.js", () => ({ CALENDAR_TOOLS: [] }));
vi.mock("../pim/meeting.js", () => ({ MEETING_TOOLS: [] }));
vi.mock("../pim/briefing.js", () => ({ BRIEFING_TOOLS: [] }));
vi.mock("../learning/memory.js", () => ({ MEMORY_TOOLS: [] }));
vi.mock("../agentcore/skill-executor.js", () => ({ SKILL_TOOLS: [] }));
vi.mock("../agentcore/skill-recorder.js", () => ({ recordSkill: vi.fn() }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../agentcore/agent-mode.js", () => ({ AGENT_MODES: [] }));
vi.mock("../billing/stripe.js", () => ({ planHasFeature: () => true, TOOL_FEATURE_MAP: {} }));
vi.mock("../agentcore/tool-result-budget.js", () => ({ capToolResult: (s: string) => s }));
vi.mock("../utilities.js", () => ({ UTILITY_TOOLS: [] }));

const { executeToolCall, ALL_TOOLS } = await import("../agentcore/tool-executor.js");

describe("get_current_time", () => {
  it("returns the user's zone, a local ISO with its offset, and UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T17:05:00Z"));
    try {
      const result = JSON.parse(await executeToolCall("u1", "get_current_time", {})) as Record<
        string,
        string
      >;
      expect(result.time_zone).toBe("America/Los_Angeles");
      expect(result.local).toBe("2026-12-18T09:05:00-08:00");
      expect(result.day_of_week).toBe("Friday");
      expect(result.utc).toBe("2026-12-18T17:05:00.000Z");
      expect(result.formatted).toContain("December 18, 2026");
      expect(result).not.toHaveProperty("kst");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is described without KST", () => {
    const tool = ALL_TOOLS.find((t) => t.function.name === "get_current_time");
    expect(tool?.function.description).not.toContain("KST");
  });
});
