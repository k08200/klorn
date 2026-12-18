// S1 (R2/R4): the chat event card's when-line and reminder line
// (packages/web/src/components/event-draft-card.tsx). The web package has no
// unit-test runner, so its pure formatters are exercised from here.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The card is a .tsx client component the api's vitest cannot parse as is
// (the web tsconfig preserves JSX). Its formatters use nothing but Intl, so
// the file is compiled here, its imports dropped, and the module loaded.
type Translate = (key: string, vars?: Record<string, string>) => string;
type Card = {
  formatDraftRange: (
    draft: { startTime: string; endTime: string; allDay?: boolean },
    timeZone: string,
    allDayLabel: string,
    locale?: string,
  ) => string;
  formatDraftReminder: (minutes: number, allDay: boolean, t: Translate) => string;
};
const source = readFileSync(
  resolve(__dirname, "../../../web/src/components/event-draft-card.tsx"),
  "utf8",
);
const compiled = ts
  .transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  .outputText.split("\n")
  .filter((line) => !/^import\s/.test(line))
  .join("\n");
const { formatDraftRange, formatDraftReminder } = (await import(
  /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
)) as Card;

const LA = "America/Los_Angeles";
const t = (key: string, vars?: Record<string, string>) =>
  `${key}${vars ? JSON.stringify(vars) : ""}`;

describe("formatDraftRange", () => {
  it("shows a one-day all-day event on its own date, whatever the display zone", () => {
    const draft = { startTime: "2027-06-01", endTime: "2027-06-02", allDay: true };
    expect(formatDraftRange(draft, LA, "종일", "ko")).toBe("6월 1일 (화) · 종일");
    expect(formatDraftRange(draft, "Asia/Seoul", "All day", "en")).toBe("Tue, Jun 1 · All day");
  });

  it("shows both dates for a multi-day all-day event (exclusive end)", () => {
    const draft = { startTime: "2027-06-01", endTime: "2027-06-04", allDay: true };
    expect(formatDraftRange(draft, LA, "All day", "en")).toBe("Tue, Jun 1 – Thu, Jun 3 · All day");
  });

  it("renders a timed event in the display zone with start and end times", () => {
    const draft = { startTime: "2027-06-01T09:00:00-07:00", endTime: "2027-06-01T10:30:00-07:00" };
    expect(formatDraftRange(draft, LA, "All day", "en")).toBe("Tue, Jun 1 · 09:00–10:30");
    // The same instants on a Seoul display fall on Jun 2.
    expect(formatDraftRange(draft, "Asia/Seoul", "All day", "en")).toBe("Wed, Jun 2 · 01:00–02:30");
  });

  it("shows both dates when a timed event crosses midnight", () => {
    const draft = { startTime: "2027-06-01T22:00:00-07:00", endTime: "2027-06-02T01:00:00-07:00" };
    expect(formatDraftRange(draft, LA, "All day", "en")).toBe(
      "Tue, Jun 1 22:00 – Wed, Jun 2 01:00",
    );
  });
});

describe("formatDraftReminder", () => {
  it("counts an all-day reminder back from 00:00 of the day", () => {
    expect(formatDraftReminder(900, true, t)).toBe(
      'chat.eventDraft.reminder{"when":"chat.eventDraft.dayBeforeAt{\\"time\\":\\"09:00\\"}"}',
    );
    expect(formatDraftReminder(0, true, t)).toContain("sameDayAt");
    expect(formatDraftReminder(2 * 1440 + 60, true, t)).toContain('\\"n\\":\\"3\\"');
  });

  it("names a timed reminder in minutes, hours or days", () => {
    expect(formatDraftReminder(30, false, t)).toContain('minutesBefore{\\"n\\":\\"30\\"}');
    expect(formatDraftReminder(120, false, t)).toContain('hoursBefore{\\"n\\":\\"2\\"}');
    expect(formatDraftReminder(1440, false, t)).toContain("chat.eventDraft.dayBefore");
    expect(formatDraftReminder(2880, false, t)).toContain('daysBefore{\\"n\\":\\"2\\"}');
    expect(formatDraftReminder(0, false, t)).toContain("atStart");
  });
});
