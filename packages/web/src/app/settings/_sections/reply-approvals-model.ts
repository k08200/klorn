/**
 * "Who Klorn may answer for you" (epic #1844, per-contact consent): the pure
 * half. GET /api/autonomy/contacts is parsed strictly: this screen states what
 * the user consented to, so an answer it cannot read (an older API during a
 * deploy, say) is an error, never an empty list. No React, so the api vitest
 * suite pins it (packages/api/src/__tests__/web-reply-approvals.test.ts).
 */

const INBOX_STATUSES = ["ready", "pending", "reconnect"] as const;
const AUTO_SEND_STATES = ["on", "paused", "plan", "org"] as const;

export interface ReplyInbox {
  /** "primary" or a linked inbox id. */
  inbox: string;
  /** The user's own address there; null while it is unknown. */
  address: string | null;
  status: (typeof INBOX_STATUSES)[number];
}

export interface ReplyGrant {
  id: string;
  inbox: string;
  /** The user's own address the approval was given on. */
  inboxAddress: string;
  address: string;
  grantedAt: string;
  expiresAt: string | null;
  /** Whether the server honours it right now. */
  inEffect: boolean;
}

export interface ReplySuggestion {
  inbox: string;
  address: string;
  sends: number;
}

export interface ApprovalsView {
  grants: ReplyGrant[];
  suggestions: ReplySuggestion[];
  inboxes: ReplyInbox[];
  /**
   * "plan" (not in the user's plan) and "org" (their organization turned it
   * off) stop every automatic reply, rules included. "paused" stops auto mode
   * only, for everyone.
   */
  autoSend: (typeof AUTO_SEND_STATES)[number];
}

type Fields = Record<string, unknown>;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
const oneOf = <T extends string>(choices: readonly T[], value: unknown): T | null =>
  choices.find((choice) => choice === value) ?? null;

/** Every item parsed, or null when the value is not a list of readable items. */
function listOf<T>(value: unknown, parse: (item: Fields) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items = value.map((item) =>
    typeof item === "object" && item !== null ? parse(item as Fields) : null,
  );
  return items.includes(null) ? null : (items as T[]);
}

function parseGrant(item: Fields): ReplyGrant | null {
  const { id, inbox, inboxAddress, address, grantedAt, expiresAt, inEffect } = item;
  if (!isText(id) || !isText(inbox) || !isText(inboxAddress) || !isText(address)) return null;
  if (!isText(grantedAt) || !isTextOrNull(expiresAt) || typeof inEffect !== "boolean") return null;
  return { id, inbox, inboxAddress, address, grantedAt, expiresAt, inEffect };
}

function parseSuggestion(item: Fields): ReplySuggestion | null {
  const { inbox, address, sends } = item;
  return isText(inbox) && isText(address) && typeof sends === "number"
    ? { inbox, address, sends }
    : null;
}

function parseInbox(item: Fields): ReplyInbox | null {
  const status = oneOf(INBOX_STATUSES, item.status);
  return isText(item.inbox) && isTextOrNull(item.address) && status
    ? { inbox: item.inbox, address: item.address, status }
    : null;
}

export function parseApprovals(raw: unknown): ApprovalsView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const fields = raw as Fields;
  const grants = listOf(fields.grants, parseGrant);
  const suggestions = listOf(fields.suggestions, parseSuggestion);
  const inboxes = listOf(fields.inboxes, parseInbox);
  const autoSend = oneOf(AUTO_SEND_STATES, fields.autoSend);
  return grants && suggestions && inboxes && autoSend
    ? { grants, suggestions, inboxes, autoSend }
    : null;
}

/** The inboxes an approval can be given on now. */
export function readyInboxes(view: ApprovalsView): ReplyInbox[] {
  return view.inboxes.filter((inbox) => inbox.status === "ready");
}

/**
 * Why an approval is not in effect: its inbox cannot be used right now
 * ("unavailable": it may come back), or it is another account now or gone
 * ("changed": only a new approval helps). null when it is in effect.
 */
export function inactiveReason(
  grant: ReplyGrant,
  inboxes: readonly ReplyInbox[],
): "unavailable" | "changed" | null {
  if (grant.inEffect) return null;
  const inbox = inboxes.find((candidate) => candidate.inbox === grant.inbox);
  const sameAccount =
    inbox !== undefined && (inbox.address === null || inbox.address === grant.inboxAddress);
  return sameAccount ? "unavailable" : "changed";
}

/**
 * The one thing to know about sending, if any. "plan" and "org" hold in every
 * mode (they stop reply rules too); the rest is about auto mode only, so it is
 * not said while the mode is unknown (null: not loaded, or it failed to load).
 */
export function sendNotice(
  view: ApprovalsView,
  mode: "BASIC" | "AUTO" | null,
): "plan" | "org" | "paused" | "nobody" | null {
  if (view.autoSend === "plan" || view.autoSend === "org") return view.autoSend;
  if (mode !== "AUTO") return null;
  if (view.autoSend === "paused") return "paused";
  return view.grants.some((grant) => grant.inEffect) ? null : "nobody";
}

/** The view after the server confirmed a removal. */
export function withoutGrant(view: ApprovalsView, grantId: string): ApprovalsView {
  return { ...view, grants: view.grants.filter((grant) => grant.id !== grantId) };
}

const FAILURE_KEYS = new Map([
  ["INVALID_ADDRESS", "settings.approvals.error.invalidAddress"],
  ["NEVER_ANSWERED", "settings.approvals.error.neverAnswered"],
  ["INBOX_UNAVAILABLE", "settings.approvals.error.inboxUnavailable"],
]);
const GENERIC_FAILURE = "settings.approvals.error.save";

/** The API's fixed `code` in apiFetch's `API <status>: <body>` message, or null. */
function failureCode(err: unknown): string | null {
  const message = err instanceof Error ? err.message : "";
  try {
    const body = JSON.parse(message.slice(message.indexOf("{"))) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

/** The i18n key for a failed approval. */
export function approvalFailureKey(err: unknown): string {
  return FAILURE_KEYS.get(failureCode(err) ?? "") ?? GENERIC_FAILURE;
}

/**
 * The API says there is no such approval: already removed (another tab, an
 * unlinked inbox). Its own code is required: a bare 404 (a proxy, a missing
 * route) says nothing about the approval, which may still be in effect.
 */
export function isMissingApproval(err: unknown): boolean {
  return (
    err instanceof Error && err.message.startsWith("API 404:") && failureCode(err) === "NOT_FOUND"
  );
}
