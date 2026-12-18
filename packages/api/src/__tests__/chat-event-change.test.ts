/**
 * S6 (calendar & chat accuracy, R7): chat drafts edit and delete cards — never
 * writes. list_events hands out Klorn ids, all_day and the user's zone; a
 * title that matches several events is answered with candidates (ask, don't
 * guess); a change card shows only what changes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.fn();
vi.mock("../llm/openai.js", () => ({
  createCompletion: (...args: unknown[]) => createCompletion(...args),
  AGENT_MODEL: "pinned/agent-model",
}));
const executeToolCall = vi.fn(async (..._args: unknown[]) => "{}");
vi.mock("../agentcore/tool-executor.js", () => ({
  executeToolCall: (...args: unknown[]) => executeToolCall(...args),
  ALL_TOOLS: ["create_event", "list_events", "delete_event", "get_current_time"].map((name) => ({
    type: "function" as const,
    function: {
      name,
      description: `shared ${name}`,
      parameters: { type: "object", properties: {} },
    },
  })),
}));
vi.mock("../llm/llm-credentials.js", () => ({
  getUserLlmCredentials: vi.fn(async () => ({ userModel: null })),
}));
vi.mock("../billing/token-usage.js", () => ({ trackTokenUsage: vi.fn(async () => {}) }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => {
  const prisma = {
    automationConfig: {
      findUnique: vi.fn(async () => ({ timezone: "America/Los_Angeles" })),
    },
    emailMessage: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  };
  return { prisma, db: prisma };
});
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForPendingAction: vi.fn() }));

type Row = {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  startTime: Date;
  endTime: Date;
  allDay: boolean;
  provider: string;
  externalId: string | null;
  sourceAccountId: string | null;
};
const readCalendarRows = vi.fn(async (_query: unknown): Promise<Row[]> => []);
const readUpcomingEvents = vi.fn(async (..._args: unknown[]): Promise<Row[]> => []);
vi.mock("../pim/calendar-read.js", () => ({
  readCalendarRows: (query: unknown) => readCalendarRows(query),
  readUpcomingEvents: (...args: unknown[]) => readUpcomingEvents(...args),
}));

const {
  CHAT_TOOL_NAMES,
  chatListEvents,
  draftEventChange,
  runChatTurn,
  validateEventChange,
  isEventChangeDraft,
} = await import("../agentcore/chat-engine.js");

const LA = "America/Los_Angeles";

function row(overrides: Partial<Row>): Row {
  return {
    id: "ev-1",
    title: "Team sync",
    description: null,
    location: null,
    startTime: new Date("2027-01-12T18:00:00Z"), // 10:00 LA
    endTime: new Date("2027-01-12T19:00:00Z"),
    allDay: false,
    provider: "GOOGLE",
    externalId: "g-1",
    sourceAccountId: null,
    ...overrides,
  };
}
const RENT = row({
  id: "ev-rent",
  title: "Rent",
  startTime: new Date("2027-06-01T00:00:00Z"),
  endTime: new Date("2027-06-02T00:00:00Z"),
  allDay: true,
  externalId: "g-rent",
});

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

/** The tool result the model was handed after the first tool call. */
function toolResult(): Record<string, unknown> {
  const messages = createCompletion.mock.calls[1]?.[0]?.messages as {
    role: string;
    content: string;
  }[];
  const tool = messages.findLast((m) => m.role === "tool");
  return JSON.parse(tool?.content ?? "{}") as Record<string, unknown>;
}

beforeEach(() => {
  createCompletion.mockReset();
  executeToolCall.mockClear();
  readCalendarRows.mockReset();
  readCalendarRows.mockResolvedValue([]);
  readUpcomingEvents.mockReset();
  readUpcomingEvents.mockResolvedValue([]);
});

describe("chat list_events (item 1)", () => {
  it("returns Klorn ids, all_day and the user's zone, times written in that zone", async () => {
    readUpcomingEvents.mockResolvedValueOnce([
      row({}),
      RENT,
      row({ id: "ev-linked", sourceAccountId: "acct-1", externalId: "g-9" }),
    ]);
    const result = JSON.parse(await chatListEvents("u1", {}, LA)) as {
      time_zone: string;
      events: Record<string, unknown>[];
    };
    expect(result.time_zone).toBe(LA);
    expect(result.events[0]).toMatchObject({
      id: "ev-1",
      all_day: false,
      start: "2027-01-12T10:00:00-08:00",
      end: "2027-01-12T11:00:00-08:00",
    });
    // All-day by its UTC date (D1), never shifted into the zone.
    expect(result.events[1]).toMatchObject({
      id: "ev-rent",
      all_day: true,
      start: "2027-06-01",
      end: "2027-06-02",
    });
    // A linked calendar's event has no id to change.
    expect(result.events[2]).toMatchObject({ id: null, readOnly: true });
    expect(result.events[0]).not.toHaveProperty("allDay");
  });

  it("reads a date window in the user's zone and filters by title", async () => {
    await chatListEvents(
      "u1",
      { start_date: "2027-06-01", end_date: "2027-06-01", query: "rent" },
      LA,
    );
    const query = readCalendarRows.mock.calls[0]?.[0] as {
      when: { startTime: { lt: Date }; endTime: { gt: Date }; title: unknown };
    };
    // 2027-06-01 00:00 → 2027-06-02 00:00 in Los Angeles (-07:00).
    expect(query.when.endTime.gt.toISOString()).toBe("2027-06-01T07:00:00.000Z");
    expect(query.when.startTime.lt.toISOString()).toBe("2027-06-02T07:00:00.000Z");
    expect(query.when.title).toEqual({ contains: "rent", mode: "insensitive" });
  });

  it("escapes LIKE wildcards in the title query", async () => {
    await chatListEvents("u1", { query: "50%_off" }, LA);
    const query = readCalendarRows.mock.calls[0]?.[0] as { when: { title: { contains: string } } };
    expect(query.when.title.contains).toBe("50\\%\\_off");
  });

  it("replaces only chat's list_events definition, and keeps update/delete out of CHAT_TOOL_NAMES (MCP)", async () => {
    createCompletion.mockResolvedValueOnce(text("hi"));
    await runChatTurn({ userId: "u1", history: [], userText: "hi" });
    const tools = createCompletion.mock.calls[0]?.[0]?.tools as {
      function: { name: string; description: string };
    }[];
    const byName = new Map(tools.map((t) => [t.function.name, t.function.description]));
    expect(byName.get("list_events")).toMatch(/Klorn's synced copy/);
    expect(byName.get("delete_event")).toMatch(/card the user confirms/);
    expect(byName.get("update_event")).toMatch(/card the user confirms/);
    expect(CHAT_TOOL_NAMES.has("delete_event")).toBe(false);
    expect(CHAT_TOOL_NAMES.has("update_event")).toBe(false);
  });
});

describe("validateEventChange (item 2)", () => {
  const before = {
    title: "Team sync",
    startTime: "2027-01-12T18:00:00.000Z",
    endTime: "2027-01-12T19:00:00.000Z",
    allDay: false,
    location: null,
    description: null,
  };

  it("a new start alone keeps the length, in the user's zone", () => {
    const out = validateEventChange(before, { start_time: "2027-01-12T15:00:00" }, LA);
    expect(out).toEqual({
      changes: { startTime: "2027-01-12T15:00:00-08:00", endTime: "2027-01-12T16:00:00-08:00" },
    });
  });

  it("lists only what changes: a same title is no change", () => {
    expect(validateEventChange(before, { summary: "Team sync", location: "Room 2" }, LA)).toEqual({
      changes: { location: "Room 2" },
    });
    expect(validateEventChange(before, { summary: "Team sync" }, LA)).toEqual({
      error: "Nothing to change: the event already reads like that.",
    });
  });

  it("an empty location clears it", () => {
    const withRoom = { ...before, location: "Room 2" };
    expect(validateEventChange(withRoom, { location: "" }, LA)).toEqual({
      changes: { location: null },
    });
  });

  it("moves an all-day event by date and keeps its span", () => {
    const allDay = { ...before, allDay: true, startTime: "2027-06-01", endTime: "2027-06-03" };
    expect(validateEventChange(allDay, { start_time: "2027-06-10" }, LA)).toEqual({
      changes: { startTime: "2027-06-10", endTime: "2027-06-12" },
    });
  });

  it("timed → all-day keeps the event's local day, with both dates", () => {
    expect(validateEventChange(before, { all_day: true }, LA)).toEqual({
      changes: { startTime: "2027-01-12", endTime: "2027-01-13", allDay: true },
    });
  });

  it("all-day → timed needs a start time", () => {
    const allDay = { ...before, allDay: true, startTime: "2027-06-01", endTime: "2027-06-02" };
    expect(validateEventChange(allDay, { all_day: false }, LA)).toHaveProperty("error");
    expect(validateEventChange(allDay, { start_time: "2027-06-01T09:00:00" }, LA)).toEqual({
      changes: {
        startTime: "2027-06-01T09:00:00-07:00",
        endTime: "2027-06-01T10:00:00-07:00",
        allDay: false,
      },
    });
  });
});

describe("draftEventChange: resolve the event, never guess (item 2)", () => {
  it("asks back when a title matches more than one event", async () => {
    readCalendarRows.mockResolvedValueOnce([row({}), row({ id: "ev-2", externalId: "g-2" })]);
    const out = await draftEventChange("u1", "delete", { title: "sync" }, LA);
    expect(out).toHaveProperty("result");
    const result = JSON.parse((out as { result: string }).result) as {
      status: string;
      candidates: { id: string }[];
    };
    expect(result.status).toBe("ambiguous");
    expect(result.candidates.map((c) => c.id)).toEqual(["ev-1", "ev-2"]);
  });

  it("a single title match drafts the card", async () => {
    readCalendarRows.mockResolvedValueOnce([RENT]);
    const out = await draftEventChange("u1", "delete", { title: "Rent" }, LA);
    expect(out).toEqual({
      draft: {
        kind: "delete",
        eventId: "ev-rent",
        before: {
          title: "Rent",
          startTime: "2027-06-01",
          endTime: "2027-06-02",
          allDay: true,
          location: null,
          description: null,
        },
        timeZone: LA,
      },
    });
  });

  it("looks an id up through the scoped read path, under AND (the scope may carry its own OR)", async () => {
    readCalendarRows.mockResolvedValueOnce([row({})]);
    await draftEventChange("u1", "update", { event_id: "ev-1", summary: "Weekly sync" }, LA);
    const query = readCalendarRows.mock.calls[0]?.[0] as {
      userId: string;
      when: { AND: unknown[] };
    };
    expect(query.userId).toBe("u1");
    expect(query.when).toEqual({
      AND: [{ OR: [{ id: "ev-1" }, { googleId: "ev-1" }, { externalId: "ev-1" }] }],
    });
  });

  it("refuses a linked calendar's event and an unknown id", async () => {
    readCalendarRows.mockResolvedValueOnce([row({ sourceAccountId: "acct-1" })]);
    const linked = await draftEventChange("u1", "delete", { event_id: "ev-1" }, LA);
    expect((linked as { result: string }).result).toMatch(/read-only/);
    const missing = await draftEventChange("u1", "delete", { event_id: "nope" }, LA);
    expect((missing as { result: string }).result).toMatch(/No event with that id/);
  });
});

describe("runChatTurn with update_event / delete_event (items 2–3)", () => {
  it("an update becomes a change card; nothing is executed", async () => {
    readCalendarRows.mockResolvedValueOnce([row({})]);
    createCompletion
      .mockResolvedValueOnce(
        toolCall("update_event", { event_id: "ev-1", start_time: "2027-01-12T15:00:00" }),
      )
      .mockResolvedValueOnce(text("Tap Apply to move it."));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "move it to 3pm" });
    expect(isEventChangeDraft(result.eventDraft)).toBe(true);
    expect(result.eventDraft).toMatchObject({
      kind: "update",
      eventId: "ev-1",
      changes: { startTime: "2027-01-12T15:00:00-08:00", endTime: "2027-01-12T16:00:00-08:00" },
      timeZone: LA,
    });
    expect(executeToolCall).not.toHaveBeenCalled();
    expect(toolResult()).toMatchObject({ status: "draft_created", action: "update" });
  });

  it("a delete becomes a delete card, never the executor's delete_event", async () => {
    readCalendarRows.mockResolvedValueOnce([RENT]);
    createCompletion
      .mockResolvedValueOnce(toolCall("delete_event", { event_id: "ev-rent" }))
      .mockResolvedValueOnce(text("Tap Delete to remove it."));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "delete rent" });
    expect(result.eventDraft).toMatchObject({ kind: "delete", eventId: "ev-rent" });
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it("an ambiguous title makes no card", async () => {
    readCalendarRows.mockResolvedValueOnce([row({}), row({ id: "ev-2" })]);
    createCompletion
      .mockResolvedValueOnce(toolCall("delete_event", { title: "sync" }))
      .mockResolvedValueOnce(text("Which one?"));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "delete sync" });
    expect(result.eventDraft).toBeNull();
    expect(toolResult()).toMatchObject({ status: "ambiguous" });
  });

  it("one calendar card per message: a create after a change card is refused", async () => {
    readCalendarRows.mockResolvedValueOnce([row({})]);
    createCompletion
      .mockResolvedValueOnce(toolCall("delete_event", { event_id: "ev-1" }))
      .mockResolvedValueOnce(
        toolCall("create_event", {
          summary: "Team sync",
          start_time: "2027-01-13T10:00:00",
          end_time: "2027-01-13T11:00:00",
        }),
      )
      .mockResolvedValueOnce(text("Done preparing."));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "replace it" });
    expect(result.eventDraft).toMatchObject({ kind: "delete" });
    const messages = createCompletion.mock.calls[2]?.[0]?.messages as {
      role: string;
      content: string;
    }[];
    expect(messages.findLast((m) => m.role === "tool")?.content).toMatch(/Only one calendar card/);
  });
});
