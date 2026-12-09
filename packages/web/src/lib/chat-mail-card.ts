// The chat's mail clean-up card (docs/design/mail-cleanup-actions.md, PR6).
//
// The assistant never cleans mail itself: it proposes, the API stores a plan,
// and the turn carries a card (`mailActionDraft`). Nothing changes until the
// user presses Confirm here — POST /api/chat/mail-plans/:id/confirm with the
// hash the card pinned, single use, 15 minutes. The undo card (the user's own
// last clean-up, decision 6) restores through the clean-up's own undo route.
// Paths carry ids only; addresses never travel in a URL.

import {
  DONE_KEYS,
  errorKey,
  type MailAction,
  type ServiceRequest,
  undoPath,
} from "../app/email/_v2/mail-cleanup-model";

/** The card type this client renders; sent with every chat turn. */
export const MAIL_ACTION_CARD = "mailAction";
export const CHAT_MAIL_PLANS_PATH = "/api/chat/mail-plans";

export type ChatPlanKind = MailAction | "block" | "unsubscribe";
export type BlockMode = "SPAM" | "TRASH" | "ARCHIVE";

export interface MailPlanCard {
  type: "plan";
  planId: string;
  idsHash: string;
  expiresAt: string;
  kind: ChatPlanKind;
  count: number;
  accounts: string[];
  topSenders: Array<{ address: string; count: number }>;
  sample: Array<{ id: string; from: string; subject: string; receivedAt: string }>;
  undoable: boolean;
  block?: {
    scope: "SENDER" | "DOMAIN";
    value: string;
    mode: BlockMode;
    applyToExisting: boolean;
    truncated: boolean;
  };
  unsubscribe?: {
    senders: Array<{ sender: string; account: string | null }>;
    needsConfirmation: Array<{ sender: string; code: string }>;
    alsoArchive: boolean;
  };
}

export interface MailUndoCard {
  type: "undo";
  batchId: string;
  action: MailAction;
  count: number;
  createdAt: string;
  undoExpiresAt: string;
}

export type MailActionCard = MailPlanCard | MailUndoCard;

const KINDS: readonly string[] = ["trash", "archive", "spam", "not_spam", "block", "unsubscribe"];
const MAIL_KINDS: readonly string[] = ["trash", "archive", "spam", "not_spam"];
const ID_RE = /^[0-9a-fA-F-]{36}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The card stored with an assistant message, or null when there is none or it
 * is not one this client understands (an older or newer shape renders as text).
 */
export function readMailActionCard(value: unknown): MailActionCard | null {
  if (!isRecord(value)) return null;
  if (value.type === "plan") {
    const ok =
      typeof value.planId === "string" &&
      ID_RE.test(value.planId) &&
      typeof value.idsHash === "string" &&
      HASH_RE.test(value.idsHash) &&
      typeof value.expiresAt === "string" &&
      typeof value.kind === "string" &&
      KINDS.includes(value.kind) &&
      typeof value.count === "number" &&
      Array.isArray(value.accounts) &&
      Array.isArray(value.topSenders) &&
      Array.isArray(value.sample);
    return ok ? (value as unknown as MailPlanCard) : null;
  }
  if (value.type === "undo") {
    const ok =
      typeof value.batchId === "string" &&
      ID_RE.test(value.batchId) &&
      typeof value.action === "string" &&
      MAIL_KINDS.includes(value.action) &&
      typeof value.count === "number" &&
      typeof value.undoExpiresAt === "string";
    return ok ? (value as unknown as MailUndoCard) : null;
  }
  return null;
}

export function chatPlanConfirmRequest(card: {
  planId: string;
  idsHash: string;
}): ServiceRequest<{ idsHash: string }> {
  return {
    path: `${CHAT_MAIL_PLANS_PATH}/${encodeURIComponent(card.planId)}/confirm`,
    body: { idsHash: card.idsHash },
  };
}

export function chatPlanCancelPath(planId: string): string {
  return `${CHAT_MAIL_PLANS_PATH}/${encodeURIComponent(planId)}/cancel`;
}

/** The undo card's Restore: the clean-up's own undo route. */
export function chatUndoPath(batchId: string): string {
  return undoPath(batchId);
}

/** Whether the card can no longer be confirmed (a plan) or restored (an undo). */
export function cardExpired(card: MailActionCard, nowMs: number): boolean {
  const at = Date.parse(card.type === "plan" ? card.expiresAt : card.undoExpiresAt);
  return Number.isNaN(at) || at <= nowMs;
}

export const TITLE_KEYS: Record<ChatPlanKind, string> = {
  trash: "chatMail.title.trash",
  archive: "chatMail.title.archive",
  spam: "chatMail.title.spam",
  not_spam: "chatMail.title.notSpam",
  block: "chatMail.title.block",
  unsubscribe: "chatMail.title.unsubscribe",
};

export const CONFIRM_KEYS: Record<ChatPlanKind, string> = {
  trash: "mailClean.review.confirmTrash",
  archive: "mailClean.review.confirmArchive",
  spam: "mailClean.review.confirmSpam",
  not_spam: "mailClean.review.confirmNotSpam",
  block: "chatMail.confirm.block",
  unsubscribe: "chatMail.confirm.unsubscribe",
};

export const BLOCK_MODE_KEYS: Record<BlockMode, string> = {
  SPAM: "chatMail.block.modeSpam",
  TRASH: "chatMail.block.modeTrash",
  ARCHIVE: "chatMail.block.modeArchive",
};

/** The undo card's line: what the last clean-up did. */
export const UNDO_LINE_KEYS: Record<MailAction, string> = {
  trash: "mailClean.recent.trash",
  archive: "mailClean.recent.archive",
  spam: "mailClean.recent.spam",
  not_spam: "mailClean.recent.notSpam",
};

/** Trash, spam, a block and an unsubscribe confirm with the danger style. */
export function isDangerKind(kind: ChatPlanKind): boolean {
  return kind !== "archive" && kind !== "not_spam";
}

const CHAT_ERROR_KEYS: Record<string, string> = {
  PUBLIC_DOMAIN: "senderBlock.error.publicDomain",
  OWN_ADDRESS: "senderBlock.error.ownAddress",
  INVALID_VALUE: "senderBlock.error.invalid",
  TOO_MANY_BLOCKS: "senderBlock.error.tooMany",
  // A chat card has no review step to go back to: the user asks again.
  PLAN_USED: "chatMail.error.used",
  PLAN_CANCELLED: "chatMail.error.cancelled",
  PLAN_MISMATCH: "chatMail.error.changed",
  PLAN_EXPIRED: "chatMail.expired",
  UNSUBSCRIBE_FAILED: "chatMail.error.unsubscribeFailed",
};

/** The translated message for a refused confirm; the clean-up's own for its codes. */
export function chatPlanErrorKey(code: string | null): string {
  if (code && CHAT_ERROR_KEYS[code]) return CHAT_ERROR_KEYS[code];
  // No code (a network error, a 500): part of it may have run.
  return code ? errorKey(code) : "chatMail.error.unknown";
}

const FINAL_CODES: readonly string[] = [
  "NOT_FOUND",
  "UNSUBSCRIBE_FAILED",
  "ALREADY_UNDONE",
  "NOT_UNDOABLE",
];

/** A refusal a retry can't fix (used, cancelled, expired, gone, or a part-run unsubscribe). */
export function isFinalRefusal(code: string | null): boolean {
  if (!code) return false;
  return FINAL_CODES.includes(code) || code.startsWith("PLAN_") || code.startsWith("UNDO_");
}

/** The confirm's answer (`data`), as far as the card reads it. */
export type ChatConfirmAnswer =
  | {
      kind: MailAction;
      result: { status: string; succeeded: number; failed: unknown[] };
    }
  | {
      kind: "block";
      block: { value: string };
      existing: { status: string; succeeded?: number } | null;
    }
  | { kind: "unsubscribe"; result: { items: Array<{ status: string }> } };

export interface CardMessage {
  key: string;
  vars: Record<string, string>;
}

const NOT_MOVED: readonly string[] = ["ERROR", "BUSY", "FAILED"];

/** A block, and what happened to the mail already in Klorn. */
function blockMessage(existing: { status: string; succeeded?: number } | null): CardMessage {
  if (existing && NOT_MOVED.includes(existing.status)) {
    return { key: "chatMail.done.blockNotMoved", vars: {} };
  }
  if (existing?.status === "RUNNING") return { key: "chatMail.done.blockMoving", vars: {} };
  const moved = existing?.succeeded ?? 0;
  return moved > 0
    ? { key: "chatMail.done.blockMoved", vars: { count: String(moved) } }
    : { key: "chatMail.done.block", vars: {} };
}

/** What the card says after Confirm. A RUNNING clean-up (the API's 202) is still running. */
export function confirmMessage(answer: ChatConfirmAnswer): CardMessage {
  if (answer.kind === "block") return blockMessage(answer.existing);
  if (answer.kind === "unsubscribe") {
    const done = answer.result.items.filter((item) => item.status === "done").length;
    return {
      key: "chatMail.done.unsubscribe",
      vars: { count: String(done), total: String(answer.result.items.length) },
    };
  }
  if (answer.result.status === "RUNNING") return { key: "mailClean.stillRunning", vars: {} };
  const keys = DONE_KEYS[answer.kind];
  const succeeded = answer.result.succeeded;
  return { key: succeeded === 1 ? keys.one : keys.many, vars: { count: String(succeeded) } };
}
