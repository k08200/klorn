/**
 * Mail clean-up on the web (docs/design/mail-cleanup-actions.md, PR3): the pure
 * part — no React — so the API's vitest covers it (web-mail-cleanup-model.test).
 *
 * The UI sits on the PR2 action service (`/api/email/actions`), behind the
 * flags `/me` reports: `user.mailCleanup` (MAIL_CLEANUP_ENABLED) opens Delete,
 * the lane clean-up and "Recently cleaned", and moves the existing archive onto
 * the service; `user.mailSpamActions` (MAIL_SPAM_ACTIONS_ENABLED, and only with
 * the first) adds Report spam / Not spam / Keep in spam. Both off: nothing here
 * is offered, and every request the web sends is today's.
 *
 * Extension point: every surface that lists per-mail actions — the phone row
 * sheet, the desktop row menu and the reader's More — renders `mailEntries()`.
 * A new action adds its id to `MailEntryId`, an entry in `mailEntries()` (behind
 * its own flag in `CleanupFlags`), and a case in the dispatcher (use-mail-cleanup.ts
 * `runEntry`, and the reader page's `runMailEntry`). Destructive entries stay last.
 *
 * PR4 / PR5 wiring: "Block sender…" (`user.senderBlock`) and "Unsubscribe…"
 * (`user.unsubscribeActions`, list mail only) are `sheet` entries: they open
 * their own confirm sheet (block-sender-sheet.tsx, unsubscribe-sheet.tsx), which
 * is the confirmation, and never reach the action service from the menu.
 */

import type { LiveTier } from "@klorn/contract";
import type { LaneView } from "./model";

export const MAIL_ACTIONS = ["trash", "archive", "spam", "not_spam"] as const;
export type MailAction = (typeof MAIL_ACTIONS)[number];

export interface CleanupFlags {
  /** MAIL_CLEANUP_ENABLED: Delete, the lane clean-up, Recently cleaned, archive via the service. */
  cleanup: boolean;
  /** MAIL_SPAM_ACTIONS_ENABLED, only together with `cleanup`: the spam actions. */
  spam: boolean;
  /** SENDER_BLOCK_ENABLED (`user.senderBlock`), only with both above: "Block sender…". */
  senderBlock: boolean;
  /** `user.unsubscribeActions`, only with `cleanup`: "Unsubscribe…" on list mail. */
  unsubscribe: boolean;
}

export const CLEANUP_OFF: CleanupFlags = {
  cleanup: false,
  spam: false,
  senderBlock: false,
  unsubscribe: false,
};

export function cleanupFlags(
  user:
    | {
        mailCleanup?: boolean;
        mailSpamActions?: boolean;
        senderBlock?: boolean;
        unsubscribeActions?: boolean;
      }
    | null
    | undefined,
): CleanupFlags {
  const cleanup = user?.mailCleanup === true;
  const spam = cleanup && user?.mailSpamActions === true;
  return {
    cleanup,
    spam,
    senderBlock: spam && user?.senderBlock === true,
    unsubscribe: cleanup && user?.unsubscribeActions === true,
  };
}

export const ACTIONS_PATH = "/api/email/actions";
/** The route takes at most this many ids per call. */
export const MAX_IDS_PER_REQUEST = 100;
/** Decision 7: more picked mails than this to delete or report ask first. */
export const CONFIRM_OVER = 20;
/** The lanes whose header offers "Clean up…". */
// lane-subset: only the no-reply lanes get a bulk clean-up (design §UI, founder 2026-11-28).
export const CLEANUP_LANES: readonly LiveTier[] = ["INFO", "SILENT"];
export const OLDER_THAN_DAYS = [7, 30, 90] as const;
export type OlderThanDays = (typeof OLDER_THAN_DAYS)[number];
export const DEFAULT_OLDER_THAN: OlderThanDays = 30;
/** How often a running or restoring batch is read back. */
export const BATCH_POLL_MS = 3_000;
/** Stop reading a batch back after this long; Recently cleaned still has it. */
export const BATCH_POLL_LIMIT_MS = 10 * 60_000;

/** Actions after which the mail leaves the list (not spam keeps its row). */
const LEAVES_LIST: ReadonlySet<MailAction> = new Set(["trash", "archive", "spam"]);

export function leavesList(action: MailAction): boolean {
  return LEAVES_LIST.has(action);
}

export interface MailSelector {
  lanes?: LiveTier[];
  from?: string;
  olderThanDays?: number;
  account?: string;
}

export interface ActionFailure {
  id: string;
  code: string;
}

/** The answer of POST /api/email/actions and of a plan's confirm. */
export interface ActionResult {
  batchId: string | null;
  status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED";
  requested: number;
  succeeded: number;
  failed: ActionFailure[];
}

export interface PlanSummary {
  planId: string;
  action: MailAction;
  count: number;
  idsHash: string;
  expiresAt: string;
  topSenders: Array<{ address: string; count: number }>;
  sample: Array<{ id: string; from: string; subject: string; receivedAt: string }>;
}

/** A row of GET /api/email/actions. */
export interface CleanupBatch {
  id: string;
  action: MailAction;
  source: string;
  status: string;
  requested: number;
  succeeded: number;
  failed: number;
  /** Mails a restore tried and could not bring back. */
  undoFailed: number;
  undoExpiresAt: string;
  undoneAt: string | null;
  createdAt: string;
}

/** POST …/:batchId/undo: done inline, or (202) running in the background. */
export type UndoAnswer =
  | { batchId: string; restored: number; failed: ActionFailure[]; late: number }
  | { batchId: string; status: "UNDOING" };

export interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
}

export interface ServiceRequest<Body> {
  path: string;
  body: Body;
}

/** POST /api/email/actions bodies: repeated ids dropped, at most 100 per call. */
export function actionRequests(
  action: MailAction,
  ids: readonly string[],
): Array<ServiceRequest<{ action: MailAction; ids: string[] }>> {
  const unique = [...new Set(ids)];
  const requests: Array<ServiceRequest<{ action: MailAction; ids: string[] }>> = [];
  for (let start = 0; start < unique.length; start += MAX_IDS_PER_REQUEST) {
    requests.push({
      path: ACTIONS_PATH,
      body: { action, ids: unique.slice(start, start + MAX_IDS_PER_REQUEST) },
    });
  }
  return requests;
}

export function planRequest(
  action: MailAction,
  selector: MailSelector,
): ServiceRequest<{ action: MailAction; selector: MailSelector }> {
  return { path: `${ACTIONS_PATH}/plan`, body: { action, selector } };
}

export function planConfirmRequest(plan: {
  planId: string;
  idsHash: string;
}): ServiceRequest<{ idsHash: string }> {
  return {
    path: `${ACTIONS_PATH}/plans/${encodeURIComponent(plan.planId)}/confirm`,
    body: { idsHash: plan.idsHash },
  };
}

export function planCancelPath(planId: string): string {
  return `${ACTIONS_PATH}/plans/${encodeURIComponent(planId)}/cancel`;
}

export function undoPath(batchId: string): string {
  return `${ACTIONS_PATH}/${encodeURIComponent(batchId)}/undo`;
}

/** The lane clean-up's selector, in the account the list is scoped to ("all" sends none). */
export function laneSelector(lane: LiveTier, olderThanDays: number, account: string): MailSelector {
  return {
    lanes: [lane],
    olderThanDays,
    ...(account !== "all" ? { account } : {}),
  };
}

/** "All from this sender": every mail Klorn holds from the address, resolved by the server. */
export function senderSelector(address: string, account: string): MailSelector {
  return {
    from: address.trim().toLowerCase(),
    ...(account !== "all" ? { account } : {}),
  };
}

/**
 * The reader's archive and delete. Flag off: exactly today's routes. Flag on:
 * the action service (one id), so the ledger records it and the undo is the
 * batch's.
 */
export function readerMailRequest(
  flags: CleanupFlags,
  action: "archive" | "trash",
  emailId: string,
): { path: string; init: RequestInit; service: boolean } {
  if (flags.cleanup) {
    return {
      path: ACTIONS_PATH,
      init: { method: "POST", body: JSON.stringify({ action, ids: [emailId] }) },
      service: true,
    };
  }
  return action === "archive"
    ? { path: `/api/email/${emailId}/archive`, init: { method: "POST" }, service: false }
    : { path: `/api/email/${emailId}`, init: { method: "DELETE" }, service: false };
}

/** Decision 7: one mail never asks (its undo is the safety); more than 20 to delete or report do. */
export function needsConfirm(action: MailAction, count: number): boolean {
  return (action === "trash" || action === "spam") && count > CONFIRM_OVER;
}

export function canCleanLane(lane: LaneView, flags: CleanupFlags): boolean {
  return flags.cleanup && lane !== "ALL" && CLEANUP_LANES.includes(lane);
}

/** A mail Gmail holds in Spam (the spam lane reads those in). */
export function isInSpam(email: { labels: readonly string[] }): boolean {
  return email.labels.includes("SPAM");
}

/** The sender every row shares (lowercased), or null when they differ or one is unknown. */
export function sharedSender(rows: ReadonlyArray<{ senderEmail: string | null }>): string | null {
  const first = rows[0]?.senderEmail?.trim().toLowerCase();
  if (!first) return null;
  return rows.every((row) => row.senderEmail?.trim().toLowerCase() === first) ? first : null;
}

export type ActionEntryId = "report_spam" | "not_spam" | "keep_spam" | "trash";
export type SheetEntryId = "unsubscribe" | "block_sender";
export type MailEntryId = ActionEntryId | SheetEntryId;

/** An entry that runs a service action on the mail. */
export interface ActionEntry {
  kind: "action";
  id: ActionEntryId;
  /** The service action the entry runs. */
  action: MailAction;
  labelKey: string;
  /** Drawn in the danger ink and kept last. */
  destructive: boolean;
}

/** An entry that opens its own confirm sheet (the sheet is the confirmation). */
export interface SheetEntry {
  kind: "sheet";
  id: SheetEntryId;
  labelKey: string;
  destructive: false;
}

export type MailEntry = ActionEntry | SheetEntry;

const ENTRY: Record<ActionEntryId, ActionEntry> = {
  report_spam: {
    kind: "action",
    id: "report_spam",
    action: "spam",
    labelKey: "mailClean.entry.reportSpam",
    destructive: false,
  },
  not_spam: {
    kind: "action",
    id: "not_spam",
    action: "not_spam",
    labelKey: "mailClean.entry.notSpam",
    destructive: false,
  },
  keep_spam: {
    kind: "action",
    id: "keep_spam",
    action: "spam",
    labelKey: "mailClean.entry.keepSpam",
    destructive: false,
  },
  trash: {
    kind: "action",
    id: "trash",
    action: "trash",
    labelKey: "mailClean.entry.trash",
    destructive: true,
  },
};

const SHEET: Record<SheetEntryId, SheetEntry> = {
  unsubscribe: {
    kind: "sheet",
    id: "unsubscribe",
    labelKey: "mailClean.entry.unsubscribe",
    destructive: false,
  },
  block_sender: {
    kind: "sheet",
    id: "block_sender",
    labelKey: "mailClean.entry.blockSender",
    destructive: false,
  },
};

/**
 * A mail's clean-up actions, in order, destructive last. Empty with the flags off.
 * `unsubscribable` comes with list rows (GET /api/email, only while the unsubscribe
 * actions are open); a caller that leaves it out — the reader, whose header holds
 * Unsubscribe — gets no Unsubscribe entry.
 */
export function mailEntries(
  email: { labels: readonly string[]; unsubscribable?: boolean },
  flags: CleanupFlags,
): MailEntry[] {
  if (!flags.cleanup) return [];
  const spamEntries = !flags.spam
    ? []
    : isInSpam(email)
      ? [ENTRY.not_spam, ENTRY.keep_spam]
      : [ENTRY.report_spam];
  const entries: MailEntry[] = [
    ...spamEntries,
    ...(flags.unsubscribe && email.unsubscribable === true ? [SHEET.unsubscribe] : []),
    ...(flags.senderBlock ? [SHEET.block_sender] : []),
    ENTRY.trash,
  ];
  return [
    ...entries.filter((entry) => !entry.destructive),
    ...entries.filter((e) => e.destructive),
  ];
}

/** Why a mail's clean-up entries cannot run (an i18n key), or null when they can. */
export function entriesBlockedReason(input: {
  isDemo: boolean;
  needsReconnect: boolean;
}): string | null {
  if (input.isDemo) return "keys.reason.demo";
  if (input.needsReconnect) return "mailClean.blocked.reconnect";
  return null;
}

export interface MergedResult {
  batchIds: string[];
  requested: number;
  succeeded: number;
  failed: ActionFailure[];
  /** A batch the server runs in the background (202), if any. */
  running: string | null;
}

/** Several calls of one action read as one outcome, with every batch kept for the undo. */
export function mergeResults(results: readonly ActionResult[]): MergedResult {
  return results.reduce<MergedResult>(
    (merged, result) => ({
      batchIds: result.batchId ? [...merged.batchIds, result.batchId] : merged.batchIds,
      requested: merged.requested + result.requested,
      succeeded: merged.succeeded + result.succeeded,
      failed: [...merged.failed, ...result.failed],
      running: result.status === "RUNNING" && result.batchId ? result.batchId : merged.running,
    }),
    { batchIds: [], requested: 0, succeeded: 0, failed: [], running: null },
  );
}

const FAILURE_KEYS: Record<string, string> = {
  NOT_CONNECTED: "mailClean.failed.reconnect",
  UNSUPPORTED: "mailClean.failed.unsupported",
  CHANGED: "mailClean.failed.changed",
  PROVIDER_RATE_LIMITED: "mailClean.failed.busy",
};

/** Why mails were not moved: the shared cause when there is one, else the general message. */
export function failureKey(failures: readonly ActionFailure[]): string {
  const codes = new Set(failures.map((failure) => failure.code));
  const only = codes.size === 1 ? [...codes][0] : null;
  return (only && FAILURE_KEYS[only]) || "mailClean.failed.some";
}

const ERROR_KEYS: Record<string, string> = {
  WEEKLY_TASTE_USED: "taste.usedUp",
  NOT_NARROWED: "mailClean.error.notNarrowed",
  PUBLIC_DOMAIN: "mailClean.error.publicDomain",
  INVALID_SELECTOR: "mailClean.error.invalid",
  UNKNOWN_ACCOUNT: "mailClean.error.unknownAccount",
  TOO_MANY: "mailClean.error.tooMany",
  PLAN_USED: "mailClean.error.planUsed",
  PLAN_CANCELLED: "mailClean.error.planUsed",
  PLAN_EXPIRED: "mailClean.error.planExpired",
  PLAN_MISMATCH: "mailClean.error.planExpired",
  BATCH_RUNNING: "mailClean.error.running",
  ALREADY_UNDONE: "mailClean.error.alreadyRestored",
  UNDO_EXPIRED: "mailClean.error.undoExpired",
  UNDO_RUNNING: "mailClean.error.restoring",
  NOT_FOUND: "mailClean.error.notFound",
};

const CODE_RE = /^[A-Z][A-Z_]{1,40}$/;

/** The route's fixed `code` out of an apiFetch error ("API 409: {json}"); null otherwise. */
export function errorCodeOf(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const start = err.message.indexOf("{");
  if (start === -1) return null;
  try {
    const parsed: unknown = JSON.parse(err.message.slice(start));
    const code = (parsed as { code?: unknown } | null)?.code;
    return typeof code === "string" && CODE_RE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** The translated message for a route refusal; the general one for anything else. */
export function errorKey(code: string | null): string {
  return (code && ERROR_KEYS[code]) || "mailClean.error.generic";
}

/** What the notice says after the action, per action (Keep in spam reads as its own). */
export const DONE_KEYS: Record<MailAction | "keep_spam", { one: string; many: string }> = {
  trash: { one: "mailClean.done.trash", many: "mailClean.done.trashMany" },
  archive: { one: "mailV2.archive.done", many: "mailV2.archive.doneMany" },
  spam: { one: "mailClean.done.spam", many: "mailClean.done.spamMany" },
  keep_spam: { one: "mailClean.done.keepSpam", many: "mailClean.done.keepSpamMany" },
  not_spam: { one: "mailClean.done.notSpam", many: "mailClean.done.notSpamMany" },
};

export type BatchPhase = "running" | "undoing" | "settled";

export function batchPhase(status: string): BatchPhase {
  if (status === "RUNNING") return "running";
  if (status === "UNDOING") return "undoing";
  return "settled";
}

export function batchProgress(batch: Pick<CleanupBatch, "requested" | "succeeded" | "failed">): {
  done: number;
  total: number;
} {
  return { done: batch.succeeded + batch.failed, total: batch.requested };
}

/**
 * The batch's Restore button: "retry" after a restore left mails behind, else
 * "restore" while the 30-day window is open and something moved; null when
 * there is nothing to restore (undone, expired, running, nothing moved).
 */
export function restoreChoice(batch: CleanupBatch, nowMs: number): "restore" | "retry" | null {
  if (batch.undoneAt) return null;
  if (Date.parse(batch.undoExpiresAt) <= nowMs) return null;
  if (batch.succeeded === 0) return null;
  if (batch.status === "PARTIAL" && batch.undoFailed > 0) return "retry";
  return batch.status === "DONE" || batch.status === "PARTIAL" ? "restore" : null;
}

/** The reader's action handed to the list (or the next mail) so its notice can offer the undo. */
export interface BatchHandoff {
  batchId: string;
  action: MailAction;
  /** The mail it was done to: a restored Gmail / Outlook mail comes back under this id. */
  emailId: string;
  subject: string | null;
}

const HANDOFF = {
  batch: "undoBatch",
  action: "undoBatchAction",
  email: "undoEmail",
  subject: "undoBatchSubject",
} as const;

/** Every hand-off parameter, for removing them once the notice is gone. */
export const BATCH_HANDOFF_PARAMS: readonly string[] = Object.values(HANDOFF);

export function writeBatchHandoff(params: URLSearchParams, handoff: BatchHandoff): void {
  params.set(HANDOFF.batch, handoff.batchId);
  params.set(HANDOFF.action, handoff.action);
  params.set(HANDOFF.email, handoff.emailId);
  if (handoff.subject) params.set(HANDOFF.subject, handoff.subject);
}

/** Ids the ledger and the mail table hand out: no slashes, spaces or controls. */
const ID_RE = /^[A-Za-z0-9_.:@=+-]{1,128}$/;
/** The longest subject the notice shows; the rest of a crafted link is dropped. */
export const HANDOFF_SUBJECT_MAX = 200;
/** C0/C1 controls and the bidi embeddings, overrides and isolates (U+202A–U+202E, U+2066–U+2069). */
export function isUnsafeChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** A subject from the URL, made safe to show: controls and bidi overrides out, capped. */
function handoffSubject(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const kept = [...raw]
    .filter((char) => !isUnsafeChar(char))
    .join("")
    .trim();
  // Cut by code points, never inside a surrogate pair.
  const clean = [...kept].slice(0, HANDOFF_SUBJECT_MAX).join("");
  return clean || null;
}

/**
 * The hand-off in the URL, or null. A link can be crafted, so only well-formed
 * ids pass and the subject is cleaned; the undo itself is a click away and the
 * server answers a batch that is not the caller's as not found.
 */
export function readBatchHandoff(
  params: Pick<URLSearchParams, "get"> | null | undefined,
): BatchHandoff | null {
  const batchId = params?.get(HANDOFF.batch)?.trim();
  const action = params?.get(HANDOFF.action);
  const emailId = params?.get(HANDOFF.email)?.trim();
  if (!batchId || !emailId || !MAIL_ACTIONS.includes(action as MailAction)) return null;
  if (!ID_RE.test(batchId) || !ID_RE.test(emailId)) return null;
  return {
    batchId,
    action: action as MailAction,
    emailId,
    subject: handoffSubject(params?.get(HANDOFF.subject)),
  };
}
