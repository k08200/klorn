/**
 * Recognising the API's "this is a Pro feature" refusal.
 *
 * With the paywall on, a paid route answers a non-entitled (FREE) user with
 *
 *   403 {"error": "...", "code": "ENTITLEMENT_REQUIRED"}
 *
 * (api billing/entitlement-guard.ts, billing/mail-account-entitlement.ts). It
 * is an expected answer, not a fault: the screen shows the upgrade notice
 * (components/pro-feature-notice.tsx) and does not report it to Sentry.
 * While the paywall is off the API never sends it, so nothing here fires.
 */

const ENTITLEMENT_REQUIRED = "ENTITLEMENT_REQUIRED";

/** What an older API sends for a BYOK save, before the refusal carried a code. */
const LEGACY_BYOK_REFUSAL = "BYOK requires an active subscription";

const API_ERROR_RE = /^API (\d{3}): /;

/** Status and JSON body of the Error apiFetch throws (`API <status>: <body>`). */
function parseApiError(err: unknown): { status: number; body: unknown } | null {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : null;
  if (message === null) return null;
  const match = API_ERROR_RE.exec(message);
  if (!match) return null;
  try {
    return { status: Number(match[1]), body: JSON.parse(message.slice(match[0].length)) };
  } catch {
    return { status: Number(match[1]), body: null };
  }
}

/** The HTTP status in an apiFetch Error, or null for anything else. */
export function apiErrorStatus(err: unknown): number | null {
  return parseApiError(err)?.status ?? null;
}

type BodyField = "code" | "error" | "file" | "limit" | "opensAt";

function bodyField(body: unknown, field: BodyField): unknown {
  if (typeof body !== "object" || body === null) return undefined;
  return (body as Record<string, unknown>)[field];
}

/** For callers that read the response themselves (raw fetch). */
export function isEntitlementResponse(status: number, body: unknown): boolean {
  return status === 403 && bodyField(body, "code") === ENTITLEMENT_REQUIRED;
}

/** The apiFetch Error, or its message, for a 403 ENTITLEMENT_REQUIRED. */
export function isEntitlementRefusal(err: unknown): boolean {
  const parsed = parseApiError(err);
  return parsed !== null && isEntitlementResponse(parsed.status, parsed.body);
}

/**
 * A checkout refused because the account already has a subscription (409
 * ALREADY_SUBSCRIBED, api routes/billing.ts) — the page is showing a stale
 * state; reload it rather than report a failure.
 */
export function isAlreadySubscribedRefusal(err: unknown): boolean {
  const parsed = parseApiError(err);
  return parsed?.status === 409 && bodyField(parsed.body, "code") === "ALREADY_SUBSCRIBED";
}

/** A field of a refusal's JSON body as text (its machine-readable `code`, a `file` name), or null. */
export function apiErrorField(err: unknown, field: Exclude<BodyField, "error">): string | null {
  const value = bodyField(parseApiError(err)?.body, field);
  if (typeof value === "number") return String(value);
  return typeof value === "string" ? value : null;
}

/**
 * An approved send whose outcome nobody knows (502 SEND_OUTCOME_UNKNOWN, api
 * routes/chat-pending-actions.ts): say "check Sent", never "failed, try again".
 */
export function isSendOutcomeUnknown(err: unknown): boolean {
  return bodyField(parseApiError(err)?.body, "code") === "SEND_OUTCOME_UNKNOWN";
}

/** A support reply whose conversation went on (409): it was closed and not sent. */
export function isReplyOutdated(err: unknown): boolean {
  return bodyField(parseApiError(err)?.body, "code") === "REPLY_OUTDATED";
}

/** A support reply after the feature was switched off (409): it was closed and not sent. */
export function isSupportRepliesOff(err: unknown): boolean {
  return bodyField(parseApiError(err)?.body, "code") === "SUPPORT_REPLIES_OFF";
}

/** BYOK save refusal: the coded one, or the uncoded one an older API sends. */
export function isByokEntitlementRefusal(err: unknown): boolean {
  if (isEntitlementRefusal(err)) return true;
  const parsed = parseApiError(err);
  return parsed?.status === 403 && bodyField(parsed.body, "error") === LEGACY_BYOK_REFUSAL;
}

/**
 * Whether to keep a FREE user from typing a BYOK key the server will refuse to
 * store. Only an explicit `entitled: false` locks it: the field is true while
 * the paywall is off and absent on an older API, and both keep today's form.
 */
export function byokLocked(user: { entitled?: boolean } | null | undefined): boolean {
  return user?.entitled === false;
}
