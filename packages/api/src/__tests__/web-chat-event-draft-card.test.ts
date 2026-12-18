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
    now?: Date,
  ) => string;
  formatDraftReminder: (minutes: number, allDay: boolean, t: Translate) => string;
  createSaveBody: (draft: Record<string, unknown>) => Record<string, unknown>;
  draftZoneLine: (draft: Record<string, unknown>, displayZone: string) => string | null;
  isSavedCard: (draft: Record<string, unknown>) => boolean;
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
const { formatDraftRange, formatDraftReminder, createSaveBody, draftZoneLine, isSavedCard } =
  (await import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
  )) as Card;

const LA = "America/Los_Angeles";
const t = (key: string, vars?: Record<string, string>) =>
  `${key}${vars ? JSON.stringify(vars) : ""}`;

const IN_2027 = new Date("2027-03-01T12:00:00Z");

describe("formatDraftRange", () => {
  it("shows a one-day all-day event on its own date, whatever the display zone", () => {
    const draft = { startTime: "2027-06-01", endTime: "2027-06-02", allDay: true };
    expect(formatDraftRange(draft, LA, "종일", "ko", IN_2027)).toBe("6월 1일 (화) · 종일");
    expect(formatDraftRange(draft, "Asia/Seoul", "All day", "en", IN_2027)).toBe(
      "Tue, Jun 1 · All day",
    );
  });

  it("shows both dates for a multi-day all-day event (exclusive end)", () => {
    const draft = { startTime: "2027-06-01", endTime: "2027-06-04", allDay: true };
    expect(formatDraftRange(draft, LA, "All day", "en", IN_2027)).toBe(
      "Tue, Jun 1 – Thu, Jun 3 · All day",
    );
  });

  it("renders a timed event in the display zone with start and end times", () => {
    const draft = { startTime: "2027-06-01T09:00:00-07:00", endTime: "2027-06-01T10:30:00-07:00" };
    expect(formatDraftRange(draft, LA, "All day", "en", IN_2027)).toBe("Tue, Jun 1 · 09:00–10:30");
    // The same instants on a Seoul display fall on Jun 2.
    expect(formatDraftRange(draft, "Asia/Seoul", "All day", "en", IN_2027)).toBe(
      "Wed, Jun 2 · 01:00–02:30",
    );
  });

  it("adds the year to a date outside the current year", () => {
    const allDay = { startTime: "2027-06-01", endTime: "2027-06-02", allDay: true };
    const in2026 = new Date("2026-12-18T12:00:00Z");
    expect(formatDraftRange(allDay, LA, "All day", "en", in2026)).toBe(
      "Tue, Jun 1, 2027 · All day",
    );
    expect(formatDraftRange(allDay, LA, "종일", "ko", in2026)).toBe("2027년 6월 1일 (화) · 종일");
    const timed = { startTime: "2027-06-01T09:00:00-07:00", endTime: "2027-06-01T10:30:00-07:00" };
    expect(formatDraftRange(timed, LA, "All day", "en", in2026)).toBe(
      "Tue, Jun 1, 2027 · 09:00–10:30",
    );
  });

  it("shows both dates when a timed event crosses midnight", () => {
    const draft = { startTime: "2027-06-01T22:00:00-07:00", endTime: "2027-06-02T01:00:00-07:00" };
    expect(formatDraftRange(draft, LA, "All day", "en", IN_2027)).toBe(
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

// S1.4 / S1.5: what Save posts, the zone line, and Saved after a reload.
describe("createSaveBody", () => {
  const card = {
    title: "Rent",
    startTime: "2027-06-01",
    endTime: "2027-06-02",
    allDay: true,
    reminderMinutes: 900,
    description: "Pay by noon",
    draftId: "0b6e7d8a-1111-4c3b-9a55-2f1e0c9d7a10",
    timeZone: "America/Los_Angeles",
    savedEventId: "ev-1",
  };

  it("posts allDay, reminderMinutes, description and draftId", () => {
    expect(createSaveBody(card)).toEqual({
      title: "Rent",
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      allDay: true,
      reminderMinutes: 900,
      description: "Pay by noon",
      draftId: "0b6e7d8a-1111-4c3b-9a55-2f1e0c9d7a10",
    });
  });

  it("never posts a CALENDAR_V2 field or the card's saved state", () => {
    const body = createSaveBody({ ...card, calendarRef: { id: "x" }, sendInvites: true });
    for (const key of ["timeZone", "calendarRef", "sendInvites", "savedEventId", "savedAt"]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it("keeps a 0-minute reminder and leaves out empty optional fields", () => {
    const body = createSaveBody({
      title: "Team sync",
      startTime: "2027-03-01T17:00:00.000Z",
      endTime: "2027-03-01T17:30:00.000Z",
      reminderMinutes: 0,
      attendees: [],
      location: "",
    });
    expect(body).toEqual({
      title: "Team sync",
      startTime: "2027-03-01T17:00:00.000Z",
      endTime: "2027-03-01T17:30:00.000Z",
      reminderMinutes: 0,
    });
  });
});

describe("draftZoneLine", () => {
  const timed = {
    title: "Team sync",
    startTime: "2027-03-01T09:00:00-08:00",
    endTime: "2027-03-01T09:30:00-08:00",
    timeZone: "America/Los_Angeles",
  };

  it("names the card's zone only when this device shows another", () => {
    expect(draftZoneLine(timed, "Asia/Seoul")).toBe("America/Los_Angeles");
    expect(draftZoneLine(timed, "America/Los_Angeles")).toBeNull();
    expect(draftZoneLine({ ...timed, timeZone: undefined }, "Asia/Seoul")).toBeNull();
  });

  it("never names a zone for an all-day card", () => {
    expect(draftZoneLine({ ...timed, allDay: true }, "Asia/Seoul")).toBeNull();
  });
});

describe("isSavedCard", () => {
  it("reads a card the API marked saved as Saved after a reload", () => {
    expect(isSavedCard({ title: "Rent", savedEventId: "ev-1" })).toBe(true);
    expect(isSavedCard({ title: "Rent" })).toBe(false);
  });
});
