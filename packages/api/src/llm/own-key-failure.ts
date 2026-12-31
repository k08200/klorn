/**
 * Why a user's own AI key does not serve, in Klorn's own three words. Read from
 * the provider's status; its text is looked at in one case and never kept.
 */

import { isCreditExhaustionError, isKeyLimitError } from "./model-fallback.js";

/** rejected: turned down or deleted. no_credit: unpaid. limit: the key's own limit is reached. */
export const OWN_KEY_FAILURES = ["rejected", "no_credit", "limit"] as const;
export type OwnKeyFailure = (typeof OWN_KEY_FAILURES)[number];

export function isOwnKeyFailure(value: unknown): value is OwnKeyFailure {
  return (OWN_KEY_FAILURES as readonly unknown[]).includes(value);
}

const REJECTED_STATUSES = new Set([401, 403]);
/** Google answers a wrong key with 400, the status of any malformed request. */
const GOOGLE_WRONG_KEY = /api key not valid|api_key_invalid/i;

/** Null when the failure says nothing about the key: an outage, a refused request. */
export function ownKeyFailureOf(err: unknown): OwnKeyFailure | null {
  if (isCreditExhaustionError(err)) return "no_credit";
  if (isKeyLimitError(err)) return "limit";
  const status = (err as { status?: unknown } | null | undefined)?.status;
  if (typeof status === "number" && REJECTED_STATUSES.has(status)) return "rejected";
  if (status === 400 && err instanceof Error && GOOGLE_WRONG_KEY.test(err.message)) {
    return "rejected";
  }
  return null;
}
