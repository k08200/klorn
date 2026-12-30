// What the web shows and asks when the lane counts cannot be read in time
// (packages/web/src/lib/lane-counts-query.ts). Run from the api suite because
// the web package has no unit-test runner (see web-hotkeys.test.ts).

import { describe, expect, it } from "vitest";
import {
  COUNTS_RETRY_AFTER_MS,
  currentCounts,
  LANE_COUNTS_RETRY,
} from "../../../web/src/lib/lane-counts-query";

const data = { counts: { QUEUE: 3 } };

describe("lane counts on screen", () => {
  it("shows the counts of a read that worked", () => {
    expect(currentCounts({ data, isError: false, failureCount: 0 })).toEqual({ QUEUE: 3 });
  });

  it("shows none before the first answer", () => {
    expect(currentCounts({ data: undefined, isError: false, failureCount: 0 })).toBeNull();
  });

  it("drops earlier counts once a refresh fails, while it asks again and after", () => {
    expect(currentCounts({ data, isError: false, failureCount: 1 })).toBeNull();
    expect(currentCounts({ data, isError: true, failureCount: 2 })).toBeNull();
    // A new read has started, but the last answer is still a failure.
    expect(currentCounts({ data, isError: true, failureCount: 0 })).toBeNull();
  });
});

describe("asking again", () => {
  it("asks once more, after the wait the server asks for on a 503", () => {
    expect(LANE_COUNTS_RETRY.retry).toBe(1);
    const busy = new Error('API 503: {"code":"query-timeout","retryable":true}');
    expect(LANE_COUNTS_RETRY.retryDelay(0, busy)).toBe(COUNTS_RETRY_AFTER_MS);
    expect(LANE_COUNTS_RETRY.retryDelay(0, new Error("Failed to fetch"))).toBe(1_000);
  });
});
