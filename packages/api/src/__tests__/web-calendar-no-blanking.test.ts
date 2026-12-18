// Source-level pins for R8 and the Year / Schedule wiring of the calendar
// screens (calendar & chat accuracy plan, S3.1, S3.3, S3.4): moving to another
// range keeps the grid on screen (React Query keepPreviousData), "Gathering
// calendar context…" shows on the very first load only, a day in the Year view
// opens the Day view, `y` reaches the Year view, and the Agenda segment reads
// "Schedule". The web package has no component test runner; the pure parts
// are tested in web-calendar-year-view / web-calendar-all-day-keys.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC = resolve(__dirname, "../../../web/src");
const read = (path: string) => readFileSync(join(WEB_SRC, path), "utf8").replace(/\r\n/g, "\n");

describe("R8: the legacy calendar page keeps its grid while a new range loads", () => {
  const page = read("app/calendar/page.tsx");

  it("keeps the previous range's events as placeholder data", () => {
    expect(page).toMatch(/placeholderData: keepPreviousData/);
    expect(page).toMatch(/const refetchingRange = isFetching && isPlaceholderData;/);
  });

  it("shows Gathering only on the first load, and never unmounts the grid for a refetch", () => {
    expect(page).toMatch(/isLoading: loading,/);
    expect(page).toMatch(/\{loading && \(\s*<div[^>]*>\s*\{t\("calendar\.gathering"\)\}/);
    expect(page).toMatch(/\{!loading && \(\s*<div\s+aria-busy=\{refetchingRange \|\| undefined\}/);
  });
});

describe("R8: Calendar v2 keeps its grid while a new range loads", () => {
  const api = read("components/calendar/calendar-v2-api.ts");
  const view = read("components/calendar/calendar-v2.tsx");

  it("keeps the previous range's events as placeholder data", () => {
    expect(api).toMatch(/placeholderData: keepPreviousData/);
  });

  it("shows Gathering only on the first load and dims (not blanks) on a refetch", () => {
    expect(view).toMatch(/const firstLoad = eventsQuery\.isLoading;/);
    expect(view).toMatch(
      /const refetchingRange = eventsQuery\.isFetching && eventsQuery\.isPlaceholderData;/,
    );
    expect(view).toMatch(/\{firstLoad \? \(\s*<p[^>]*>\s*\{t\("calendar\.gathering"\)\}/);
  });
});

describe("Year and Schedule wiring in Calendar v2", () => {
  const view = read("components/calendar/calendar-v2.tsx");

  it("opens the Day view on a day picked in the Year view", () => {
    expect(view).toMatch(
      /const openDay = \(dayKey: string\) => \{\s*setAnchor\(dayKey\);\s*setChosenView\("day"\);/,
    );
    expect(view).toMatch(/<YearView[\s\S]*?onOpenDay=\{openDay\}/);
  });

  it("routes the view keys (y / 6 among them) through VIEW_KEYS", () => {
    expect(view).toMatch(/else if \(VIEW_KEYS\[key\]\) goView\(VIEW_KEYS\[key\]\);/);
  });

  it("labels the agenda segment Schedule (일정 / 日程)", () => {
    expect(view).toMatch(/agenda: t\("calendar\.v2\.view\.schedule"\)/);
    expect(read("lib/locales/en.ts")).toMatch(/"calendar\.v2\.view\.schedule": "Schedule"/);
    expect(read("lib/locales/ko.ts")).toMatch(/"calendar\.v2\.view\.schedule": "일정"/);
    expect(read("lib/locales/zh.ts")).toMatch(/"calendar\.v2\.view\.schedule": "日程"/);
  });
});
