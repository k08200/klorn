/**
 * S1 (calendar & chat accuracy, R1/R3/R4/R5): chat drafts follow the USER's
 * zone, never a fixed +09:00, and carry all-day, reminder and description.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.fn();
vi.mock("../llm/openai.js", () => ({
  createCompletion: (...args: unknown[]) => createCompletion(...args),
  AGENT_MODEL: "pinned/agent-model",
}));
vi.mock("../agentcore/tool-executor.js", () => ({
  executeToolCall: vi.fn(async () => "{}"),
  ALL_TOOLS: ["create_event", "get_current_time"].map((name) => ({
    type: "function" as const,
    function: { name, description: name, parameters: { type: "object", properties: {} } },
  })),
}));
vi.mock("../llm/llm-credentials.js", () => ({
  getUserLlmCredentials: vi.fn(async () => ({ userModel: null })),
}));
vi.mock("../billing/token-usage.js", () => ({ trackTokenUsage: vi.fn(async () => {}) }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
const zone = { value: "America/Los_Angeles" };
vi.mock("../db.js", () => {
  const prisma = {
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: zone.value })) },
    emailMessage: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  };
  return { prisma, db: prisma };
});
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForPendingAction: vi.fn() }));

const { allDayRange, chatSystemPrompt, currentTimeLine, runChatTurn, validateEventDraft } =
  await import("../agentcore/chat-engine.js");

const LA = "America/Los_Angeles";

function toolCall(name: string, args: Record<string, unknown>) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
  };
}
const text = (content: string) => ({ choices: [{ message: { role: "assistant", content } }] });

beforeEach(() => {
  createCompletion.mockReset();
  zone.value = LA;
});

describe("currentTimeLine", () => {
  it("states the LA offset in winter (-08:00) and summer (-07:00)", () => {
    expect(currentTimeLine(new Date("2026-12-18T17:00:00Z"), LA)).toBe(
      "Current time: 2026-12-18T09:00:00-08:00 (America/Los_Angeles), Friday",
    );
    expect(currentTimeLine(new Date("2027-06-01T16:30:00Z"), LA)).toBe(
      "Current time: 2027-06-01T09:30:00-07:00 (America/Los_Angeles), Tuesday",
    );
  });

  it("still serves a Seoul user with +09:00", () => {
    expect(currentTimeLine(new Date("2026-12-18T00:00:00Z"), "Asia/Seoul")).toContain(
      "2026-12-18T09:00:00+09:00 (Asia/Seoul)",
    );
  });
});

describe("the chat prompt", () => {
  it("no longer hard-codes +09:00 and teaches all-day and reminders", () => {
    const prompt = chatSystemPrompt({ send: false, cleanup: false });
    expect(prompt).not.toContain("+09:00");
    expect(prompt).toContain("all_day");
    expect(prompt).toContain("reminder_minutes");
  });

  it("injects the user's zone as a system line each turn", async () => {
    createCompletion.mockResolvedValueOnce(text("ok"));
    await runChatTurn({ userId: "u1", history: [], userText: "hi" });
    const messages = createCompletion.mock.calls[0]?.[0].messages as {
      role: string;
      content: string;
    }[];
    const clock = messages.find(
      (m) => m.role === "system" && m.content.startsWith("Current time:"),
    );
    expect(clock?.content).toMatch(/-0[78]:00 \(America\/Los_Angeles\)/);
  });
});

describe("validateEventDraft", () => {
  it("reads a naive time in the user's zone, not the server's", () => {
    const draft = validateEventDraft(
      { summary: "Call", start_time: "2027-06-01T09:00:00", end_time: "2027-06-01T10:00:00" },
      LA,
    );
    expect(draft).toMatchObject({
      startTime: "2027-06-01T09:00:00-07:00",
      endTime: "2027-06-01T10:00:00-07:00",
      timeZone: LA,
    });
    expect(draft?.allDay).toBeUndefined();
  });

  it("keeps an explicit offset's instant, shown in the user's zone", () => {
    const draft = validateEventDraft(
      {
        summary: "Call",
        start_time: "2027-06-01T09:00:00+09:00",
        end_time: "2027-06-01T10:00:00+09:00",
      },
      LA,
    );
    expect(draft?.startTime).toBe("2027-05-31T17:00:00-07:00");
  });

  it("makes the founder's Remitly request an all-day draft on Jun 1 with a reminder", () => {
    const draft = validateEventDraft(
      {
        summary: "Remitly 55달러 보내기",
        start_time: "2027-06-01",
        end_time: "2027-06-01",
        all_day: true,
        reminder_minutes: 900,
        description: "  $55 to mom  ",
      },
      LA,
    );
    expect(draft).toEqual({
      title: "Remitly 55달러 보내기",
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      timeZone: LA,
      allDay: true,
      reminderMinutes: 900,
      description: "$55 to mom",
    });
  });

  it("treats a date-only start as all-day even without the flag", () => {
    const draft = validateEventDraft({ summary: "Pay day", start_time: "2027-06-01" }, LA);
    expect(draft).toMatchObject({ allDay: true, startTime: "2027-06-01", endTime: "2027-06-02" });
  });

  it("reads a full-ISO all-day value by its local date in the user's zone (D2)", () => {
    // 2027-06-01T00:00:00Z is still May 31 in Los Angeles.
    const draft = validateEventDraft(
      {
        summary: "x",
        start_time: "2027-06-01T07:00:00Z",
        end_time: "2027-06-02T07:00:00Z",
        all_day: true,
      },
      LA,
    );
    expect(draft).toMatchObject({ startTime: "2027-06-01", endTime: "2027-06-02" });
  });

  it("drops an out-of-range or fractional reminder instead of guessing", () => {
    const base = { summary: "x", start_time: "2027-06-01", all_day: true };
    expect(
      validateEventDraft({ ...base, reminder_minutes: 50_000 }, LA)?.reminderMinutes,
    ).toBeUndefined();
    expect(
      validateEventDraft({ ...base, reminder_minutes: 1.5 }, LA)?.reminderMinutes,
    ).toBeUndefined();
    expect(
      validateEventDraft({ ...base, reminder_minutes: -1 }, LA)?.reminderMinutes,
    ).toBeUndefined();
    expect(validateEventDraft({ ...base, reminder_minutes: 0 }, LA)?.reminderMinutes).toBe(0);
    expect(validateEventDraft({ ...base, reminder_minutes: 40_320 }, LA)?.reminderMinutes).toBe(
      40_320,
    );
  });

  it("rejects a timed draft whose end is not after its start", () => {
    expect(
      validateEventDraft(
        { summary: "x", start_time: "2027-06-01T09:00:00", end_time: "2027-06-01T09:00:00" },
        LA,
      ),
    ).toBeNull();
    expect(validateEventDraft({ summary: "x", start_time: "2027-06-01T09:00:00" }, LA)).toBeNull();
  });
});

describe("allDayRange", () => {
  it("keeps a multi-day exclusive end and fixes an inclusive one", () => {
    expect(allDayRange("2027-06-01", "2027-06-04", LA)).toEqual({
      startDate: "2027-06-01",
      endDate: "2027-06-04",
    });
    // An end late on Jun 3 (inclusive) covers Jun 3.
    expect(allDayRange("2027-06-01", "2027-06-03T23:59:00", LA)?.endDate).toBe("2027-06-04");
    // Local midnight of Jun 3 is already exclusive.
    expect(allDayRange("2027-06-01", "2027-06-03T00:00:00-07:00", LA)?.endDate).toBe("2027-06-03");
  });
});

describe("runChatTurn create_event", () => {
  it("drafts in the user's zone with the new fields", async () => {
    createCompletion
      .mockResolvedValueOnce(
        toolCall("create_event", {
          summary: "Remitly",
          start_time: "2027-06-01",
          end_time: "2027-06-02",
          all_day: true,
          reminder_minutes: 900,
        }),
      )
      .mockResolvedValueOnce(text("카드를 확인해 주세요."));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "6월 1일 Remitly" });
    expect(result.eventDraft).toMatchObject({
      allDay: true,
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      reminderMinutes: 900,
      timeZone: LA,
    });
  });
});
