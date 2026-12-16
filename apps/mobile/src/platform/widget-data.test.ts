import { describe, expect, it } from "vitest";
import { WIDGET_MEETINGS, type WidgetSnapshot, widgetPayload } from "./widget-data";

const base: WidgetSnapshot = {
  signedIn: true,
  push: 3,
  approvals: 2,
  meetings: [{ start: "2026-12-16T02:00:00.000Z", end: "2026-12-16T03:00:00.000Z" }],
  updatedAt: "2026-12-16T01:00:00.000Z",
};

describe("widgetPayload", () => {
  it("keeps counts and meeting times only", () => {
    const withExtras = {
      ...base,
      meetings: [{ ...base.meetings[0], title: "Board meeting" }],
      subject: "Contract v2",
    } as unknown as WidgetSnapshot;
    const out = widgetPayload(withExtras);
    expect(out).toEqual(base);
    expect(JSON.stringify(out)).not.toMatch(/Board|Contract/);
  });

  it("clamps counts and drops unreadable or extra meetings", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      start: `2026-12-16T0${i % 10}:00:00.000Z`,
      end: `2026-12-16T0${i % 10}:30:00.000Z`,
    }));
    const out = widgetPayload({
      ...base,
      push: -2,
      approvals: 2.9,
      meetings: [{ start: "soon", end: "later" }, ...many],
    });
    expect(out.push).toBe(0);
    expect(out.approvals).toBe(2);
    expect(out.meetings).toHaveLength(WIDGET_MEETINGS);
    expect(out.meetings[0]?.start).toBe(many[0]?.start);
  });
});
