/**
 * S1.1–S1.2 and R5 (plan 2026-12-18): the real create_event tool schema the
 * model sees carries all-day, a bounded reminder and a description, and no
 * example pins a +09:00 offset; a draft keeps the description, trimmed and capped.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

const { CALENDAR_TOOLS } = await import("../pim/calendar.js");
const { validateEventDraft } = await import("../agentcore/chat-engine.js");

type Schema = {
  name: string;
  description: string;
  parameters: { properties: Record<string, Record<string, unknown>> };
};

function tool(name: string): Schema {
  const found = CALENDAR_TOOLS.find((t) => t.function.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found.function as unknown as Schema;
}

describe("CALENDAR_TOOLS create_event", () => {
  it("offers all_day, a 0–40320 minute reminder and a description", () => {
    const props = tool("create_event").parameters.properties;
    expect(props.all_day?.type).toBe("boolean");
    expect(props.reminder_minutes).toMatchObject({ type: "integer", minimum: 0, maximum: 40320 });
    expect(props.description?.type).toBe("string");
  });

  it("names no fixed +09:00 offset in any calendar tool text", () => {
    const text = JSON.stringify(
      CALENDAR_TOOLS.map((t) => ({
        description: t.function.description,
        parameters: t.function.parameters,
      })),
    );
    expect(text).not.toContain("+09:00");
    expect(text).not.toMatch(/KST|Asia\/Seoul/);
  });

  it("tells the model an all-day end is the exclusive date", () => {
    const end = tool("create_event").parameters.properties.end_time?.description as string;
    expect(end).toMatch(/EXCLUSIVE end date/);
  });
});

describe("validateEventDraft description (R5)", () => {
  const LA = "America/Los_Angeles";
  const base = { summary: "Rent", start_time: "2027-06-01", end_time: "2027-06-02" };

  it("keeps a description, trimmed", () => {
    const draft = validateEventDraft({ ...base, description: "  Pay by noon  " }, LA);
    expect(draft?.description).toBe("Pay by noon");
  });

  it("caps a long description at 4000 characters", () => {
    const draft = validateEventDraft({ ...base, description: "x".repeat(5000) }, LA);
    expect(draft?.description).toHaveLength(4000);
  });

  it("drops a blank or non-string description", () => {
    expect(validateEventDraft({ ...base, description: "   " }, LA)?.description).toBeUndefined();
    expect(validateEventDraft({ ...base, description: 42 }, LA)?.description).toBeUndefined();
  });
});
