/**
 * How the web asks for the lane counts (`GET /api/email/lane-counts`) and what
 * it shows when the server could not count in time. One rule for Today and Mail,
 * which share the cache entry:
 *
 * - a 503 is asked once more by itself, after the wait the server asks for;
 * - from the first failure until a read succeeds, no count is shown. Counts from
 *   before the failure may be wrong by now, and nothing on the screen would say so.
 */

import { apiErrorStatus } from "./entitlement";

const HTTP_SERVICE_UNAVAILABLE = 503;
/** The API's `retry-after` on a read that ran out of time (routes/lane-read-guards.ts). */
export const COUNTS_RETRY_AFTER_MS = 5_000;
const OTHER_RETRY_MS = 1_000;

/** Spread into the counts query. */
export const LANE_COUNTS_RETRY = {
  retry: 1,
  retryDelay: (_failures: number, err: unknown): number =>
    apiErrorStatus(err) === HTTP_SERVICE_UNAVAILABLE ? COUNTS_RETRY_AFTER_MS : OTHER_RETRY_MS,
} as const;

interface CountsRead<T> {
  data: { counts: T } | undefined;
  isError: boolean;
  /** Failures of the read now running; back to 0 when a new one starts. */
  failureCount: number;
}

/** The counts to show: null while there are none, or while the last read failed. */
export function currentCounts<T>({ data, isError, failureCount }: CountsRead<T>): T | null {
  if (isError || failureCount > 0) return null;
  return data?.counts ?? null;
}
