// Source-level pins for the Calendar v2 web screen (CALENDAR_V2 /
// SCHEDULING_PANEL): the page keeps the legacy calendar when the flag is off,
// and every `calendar.v2.*` string the code names exists in en, ko and zh.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC = resolve(__dirname, "../../../web/src");
const CAL_DIR = join(WEB_SRC, "components/calendar");

function read(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

function localeKeys(locale: string): Set<string> {
  const text = read(join(WEB_SRC, `lib/locales/${locale}.ts`));
  return new Set([...text.matchAll(/^\s*"(calendar\.v2\.[^"]+)":/gm)].map((m) => m[1]));
}

// The v2 sources: the components/calendar files the redesign added (the
// legacy calendar components there are not part of this check).
const V2_FILES = walk(CAL_DIR).filter((f) => read(f).includes("calendar.v2."));

describe("calendar page flag gate", () => {
  const page = read(join(WEB_SRC, "app/calendar/page.tsx"));

  it("renders Calendar v2 only when /me says CALENDAR_V2 is on, else the legacy view", () => {
    expect(page).toMatch(/const flags = calendarFlagsOf\(user\);/);
    expect(page).toMatch(
      /flags\.calendarV2 \? <CalendarV2 flags=\{flags\} \/> : <CalendarView \/>/,
    );
  });
});

describe("calendar v2 strings", () => {
  const en = localeKeys("en");
  const ko = localeKeys("ko");
  const zh = localeKeys("zh");

  it("has the same calendar.v2 keys in every locale", () => {
    expect(en.size).toBeGreaterThan(100);
    expect([...en].filter((k) => !ko.has(k))).toEqual([]);
    expect([...en].filter((k) => !zh.has(k))).toEqual([]);
    expect([...ko].filter((k) => !en.has(k))).toEqual([]);
    expect([...zh].filter((k) => !en.has(k))).toEqual([]);
  });

  it("names no key that is missing (literal keys)", () => {
    expect(V2_FILES.length).toBeGreaterThan(5);
    const missing: string[] = [];
    for (const file of V2_FILES) {
      // `scope: "calendar.v2.…"` names an error-report scope, not a string.
      for (const m of read(file).matchAll(/(?<!scope: )"(calendar\.v2\.[A-Za-z0-9_.]+)"/g)) {
        if (!en.has(m[1])) missing.push(`${file.slice(CAL_DIR.length)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("has a string for every key built from a value (errors, questions)", () => {
    const families: Record<string, readonly string[]> = {
      "calendar.v2.composer.error.": [
        "title",
        "titleLong",
        "date",
        "time",
        "duration",
        "timeZone",
        "guests",
        "tooManyGuests",
      ],
      "calendar.v2.find.error.": [
        "people",
        "tooManyPeople",
        "range",
        "hours",
        "zone",
        "tooManyZones",
      ],
      "calendar.v2.schedule.ask.": ["date", "time", "meridiem", "when"],
    };
    const missing = Object.entries(families).flatMap(([prefix, values]) =>
      values.map((v) => prefix + v).filter((k) => !en.has(k)),
    );
    expect(missing).toEqual([]);
  });
});
