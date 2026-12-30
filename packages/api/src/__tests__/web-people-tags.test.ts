// The People home's own tag colours (founder design v10, picture 3): each pair
// is read out of people-home.css and must stay readable.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mailDeadlines, withDeadlines } from "../../../web/src/components/calendar/people-week";
import { chatActionCard } from "../../../web/src/lib/chat-action-model";
import { contrastRatio, parseHex } from "../../../web/src/lib/contrast";

const CSS = readFileSync(resolve(__dirname, "../../../web/src/app/people-home.css"), "utf8");

describe("People home lane tags", () => {
  for (const lane of ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"]) {
    it(`${lane} reads at 4.5:1`, () => {
      const rule = new RegExp(
        `\\.lane-chip\\[data-lane="${lane}"\\] \\{\\s*color: (#\\w{6}) !important;\\s*background: (#\\w{6}) !important;`,
      ).exec(CSS);
      expect(rule).not.toBeNull();
      const [, ink, paper] = rule as RegExpExecArray;
      expect(contrastRatio(parseHex(ink), parseHex(paper))).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe("the schedule's deadlines", () => {
  const event = (id: string, startTime: string, allDay = false) => ({ id, startTime, allDay });
  const due = (title: string, dueAt: string, dueTimeKnown = true) => ({
    emailId: title,
    title,
    name: null,
    dueAt,
    dueTimeKnown,
  });

  it("stand at their time, and a day-only one comes first", () => {
    const deadlines = mailDeadlines(
      [due("noon", "2026-12-23T12:00:00Z"), due("day", "2026-12-23T23:59:00Z", false)],
      "2026-12-23",
      "UTC",
    );
    const day = withDeadlines(
      [
        event("holiday", "2026-12-23T00:00:00Z", true),
        event("early", "2026-12-23T09:00:00Z"),
        event("late", "2026-12-23T15:00:00Z"),
      ],
      deadlines,
    );
    expect(day.map((e) => ("event" in e ? e.event.id : e.deadline.title))).toEqual([
      "day",
      "holiday",
      "early",
      "noon",
      "late",
    ]);
  });
});

describe("the account a prepared mail leaves from", () => {
  const action = { id: "a", status: "PENDING", toolName: "send_email", toolArgs: { to: "a@b.co" } };

  it("is the server's, and absent when an older server does not say", () => {
    expect(chatActionCard({ ...action, fromInbox: "inbox-2" })?.fromInbox).toBe("inbox-2");
    expect(chatActionCard({ ...action, fromInbox: null })?.fromInbox).toBeNull();
    expect(chatActionCard(action)).not.toHaveProperty("fromInbox");
  });
});
