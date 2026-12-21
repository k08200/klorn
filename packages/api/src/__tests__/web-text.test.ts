// Pins formatRelative / formatRelativeIntl in packages/web/src/lib/text.ts.
// The web package has no unit-test runner, so these pure helpers are exercised
// from the API suite, like web-meeting-link.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRelative, formatRelativeIntl } from "../../../web/src/lib/text";

// Mid-year, midday local time: offsets below never cross a DST or midnight
// edge, so the results do not depend on the machine's time zone.
const NOW = new Date(2026, 5, 15, 12, 0, 0);
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("formatRelative", () => {
  it.each([[null], [undefined], ["not a date"]])(
    "returns Just now for %s",
    (value) => {
      expect(formatRelative(value)).toBe("Just now");
    },
  );

  it("returns Just now for a future date and for under a minute", () => {
    expect(formatRelative(ago(-5 * MIN))).toBe("Just now");
    expect(formatRelative(ago(59 * SEC))).toBe("Just now");
  });

  it("renders minutes from 1 to 59", () => {
    expect(formatRelative(ago(1 * MIN))).toBe("1m ago");
    expect(formatRelative(ago(59 * MIN))).toBe("59m ago");
  });

  it("renders hours from 1 to 23", () => {
    expect(formatRelative(ago(60 * MIN))).toBe("1h ago");
    expect(formatRelative(ago(23 * HOUR))).toBe("23h ago");
  });

  it("renders a short date at 24 hours, without the year in the same year", () => {
    expect(formatRelative(ago(24 * HOUR))).toBe("Jun 14");
  });

  it("adds a 2-digit year when the date is in another year", () => {
    expect(formatRelative(new Date(2025, 0, 3, 12))).toBe("Jan 3, 25");
  });

  it("accepts an ISO string", () => {
    expect(formatRelative(ago(3 * MIN).toISOString())).toBe("3m ago");
  });
});

describe("formatRelativeIntl", () => {
  it.each([[null], [undefined], ["not a date"]])(
    "returns the caller's just-now string for %s",
    (value) => {
      expect(formatRelativeIntl(value, "en", "just now")).toBe("just now");
    },
  );

  it("returns just-now for a future date and for under a minute", () => {
    expect(formatRelativeIntl(ago(-5 * MIN), "en", "just now")).toBe("just now");
    expect(formatRelativeIntl(ago(59 * SEC), "en", "just now")).toBe("just now");
  });

  it("renders minutes, hours and days in English", () => {
    expect(formatRelativeIntl(ago(5 * MIN), "en", "just now")).toBe("5 minutes ago");
    expect(formatRelativeIntl(ago(2 * HOUR), "en", "just now")).toBe("2 hours ago");
    expect(formatRelativeIntl(ago(3 * DAY), "en", "just now")).toBe("3 days ago");
  });

  it("renders minutes, hours and days in Korean", () => {
    expect(formatRelativeIntl(ago(5 * MIN), "ko", "방금")).toBe("5분 전");
    expect(formatRelativeIntl(ago(2 * HOUR), "ko", "방금")).toBe("2시간 전");
    expect(formatRelativeIntl(ago(3 * DAY), "ko", "방금")).toBe("3일 전");
  });

  it("renders a short date at 30 days or more", () => {
    expect(formatRelativeIntl(ago(30 * DAY), "en", "just now")).toBe("May 16");
  });
});
