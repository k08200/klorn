/**
 * The chat's mail clean-up card (docs/design/mail-cleanup-actions.md, PR6),
 * ported from the web's lib/chat-mail-card.ts. Pure: no React, no DOM.
 *
 * The assistant never cleans mail itself. It proposes, the API stores a plan,
 * and the turn carries a card (`mailActionDraft`). Nothing changes until the
 * user presses the card's button: POST /api/chat/mail-plans/:id/confirm with
 * the hash the card pinned, single use, 15 minutes. The undo card restores the
 * user's own last clean-up. The API sends a card only while
 * CHAT_MAIL_ACTIONS_ENABLED (OFF by default) is open to the user.
 */
import type { MessageKey, Params, PluralBase } from "../../i18n";

/** The card type this app renders; sent with every chat turn. */
export const MAIL_ACTION_CARD = "mailAction";

const MAIL_KINDS = ["trash", "archive", "spam", "not_spam"] as const;
const PLAN_KINDS = [...MAIL_KINDS, "block", "unsubscribe"] as const;
const BLOCK_MODES = ["SPAM", "TRASH", "ARCHIVE"] as const;
export type MailKind = (typeof MAIL_KINDS)[number];
export type PlanKind = (typeof PLAN_KINDS)[number];
export type BlockMode = (typeof BLOCK_MODES)[number];

export interface MailPlanCard {
  type: "plan";
  planId: string;
  idsHash: string;
  expiresAt: string;
  kind: PlanKind;
  count: number;
  accounts: string[];
  topSenders: Array<{ address: string; count: number }>;
  sample: Array<{ id: string; from: string; subject: string }>;
  block: { value: string; mode: BlockMode; applyToExisting: boolean; truncated: boolean } | null;
  unsubscribe: { senders: string[]; needsConfirmation: number; alsoArchive: boolean } | null;
}

export interface MailUndoCard {
  type: "undo";
  batchId: string;
  action: MailKind;
  count: number;
  undoExpiresAt: string;
}

export type MailCard = MailPlanCard | MailUndoCard;

const ID_RE = /^[0-9a-fA-F-]{36}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null;
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(isRow) : [];
}

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return list.find((item) => item === value) ?? null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function planOf(v: Row): MailPlanCard | null {
  const kind = oneOf(PLAN_KINDS, v.kind);
  if (!kind || !ID_RE.test(str(v.planId)) || !HASH_RE.test(str(v.idsHash))) return null;
  if (typeof v.count !== "number" || typeof v.expiresAt !== "string") return null;
  // A block or an unsubscribe says who it is about, or it is not offered at all.
  const mode = isRow(v.block) ? oneOf(BLOCK_MODES, v.block.mode) : null;
  const block =
    kind === "block" && isRow(v.block) && mode && str(v.block.value)
      ? {
          value: str(v.block.value),
          mode,
          applyToExisting: v.block.applyToExisting === true,
          truncated: v.block.truncated === true,
        }
      : null;
  const senders = isRow(v.unsubscribe)
    ? rows(v.unsubscribe.senders)
        .map((s) => str(s.sender))
        .filter(Boolean)
    : [];
  const unsubscribe =
    kind === "unsubscribe" && isRow(v.unsubscribe) && senders.length > 0
      ? {
          senders,
          needsConfirmation: rows(v.unsubscribe.needsConfirmation).length,
          alsoArchive: v.unsubscribe.alsoArchive === true,
        }
      : null;
  if ((kind === "block" && !block) || (kind === "unsubscribe" && !unsubscribe)) return null;
  return {
    type: "plan",
    planId: str(v.planId),
    idsHash: str(v.idsHash),
    expiresAt: v.expiresAt,
    kind,
    count: v.count,
    accounts: Array.isArray(v.accounts) ? v.accounts.map(str).filter(Boolean) : [],
    topSenders: rows(v.topSenders)
      .filter((s) => str(s.address) && typeof s.count === "number")
      .map((s) => ({ address: str(s.address), count: s.count as number })),
    sample: rows(v.sample).map((m) => ({
      id: str(m.id),
      from: str(m.from),
      subject: str(m.subject),
    })),
    block,
    unsubscribe,
  };
}

/** The card stored with a reply, or null when there is none or the app does not know its shape. */
export function readMailCard(value: unknown): MailCard | null {
  if (!isRow(value)) return null;
  if (value.type === "plan") return planOf(value);
  if (value.type !== "undo") return null;
  const action = oneOf(MAIL_KINDS, value.action);
  if (!action || !ID_RE.test(str(value.batchId))) return null;
  if (typeof value.count !== "number" || typeof value.undoExpiresAt !== "string") return null;
  return {
    type: "undo",
    batchId: str(value.batchId),
    action,
    count: value.count,
    undoExpiresAt: value.undoExpiresAt,
  };
}

export function cardDeadline(card: MailCard): number {
  return Date.parse(card.type === "plan" ? card.expiresAt : card.undoExpiresAt);
}

/** Whether the card can no longer be used. A date that cannot be read counts as past. */
export function cardExpired(card: MailCard, now: number): boolean {
  const at = cardDeadline(card);
  return Number.isNaN(at) || at <= now;
}

/** A line to show: a plain key, or a plural base with its count. */
export type Line =
  | { key: MessageKey; params?: Params }
  | { plural: PluralBase; count: number; params?: Params };

const TITLES: Record<Exclude<PlanKind, "block">, PluralBase> = {
  trash: "assistant.mailCard.title.trash",
  archive: "assistant.mailCard.title.archive",
  spam: "assistant.mailCard.title.spam",
  not_spam: "assistant.mailCard.title.notSpam",
  unsubscribe: "assistant.mailCard.title.unsubscribe",
};

export function titleOf(card: MailPlanCard): Line {
  return card.kind === "block"
    ? { key: "assistant.mailCard.title.block", params: { value: card.block?.value ?? "" } }
    : { plural: TITLES[card.kind], count: card.count };
}

export const CONFIRM_KEYS: Record<PlanKind, MessageKey> = {
  trash: "assistant.mailCard.confirm.trash",
  archive: "assistant.mailCard.confirm.archive",
  spam: "assistant.mailCard.confirm.spam",
  not_spam: "assistant.mailCard.confirm.notSpam",
  block: "assistant.mailCard.confirm.block",
  unsubscribe: "assistant.mailCard.confirm.unsubscribe",
};

export const BLOCK_MODE_KEYS: Record<BlockMode, MessageKey> = {
  SPAM: "assistant.mailCard.block.spam",
  TRASH: "assistant.mailCard.block.trash",
  ARCHIVE: "assistant.mailCard.block.archive",
};

/** How the user takes it back: an unsubscribe never, a block on the web, the rest by asking here. */
export function undoNoteOf(kind: PlanKind): MessageKey {
  if (kind === "unsubscribe") return "assistant.mailCard.noUndo";
  return kind === "block" ? "assistant.mailCard.undoBlock" : "assistant.mailCard.undoNote";
}

/** Everything but archiving and "not spam" confirms with the danger button. */
export function isDangerKind(kind: PlanKind): boolean {
  return kind !== "archive" && kind !== "not_spam";
}

const DONE: Record<MailKind, PluralBase> = {
  trash: "assistant.mailCard.done.trash",
  archive: "assistant.mailCard.done.archive",
  spam: "assistant.mailCard.done.spam",
  not_spam: "assistant.mailCard.done.notSpam",
};

/** What a clean-up did ("12 emails moved to Trash"): its result, and the undo card's line. */
export function doneLine(action: MailKind, count: number): Line {
  return { plural: DONE[action], count };
}

/** `data` of the confirm's answer (mail/chat-mail-confirm.ts), as far as the card reads it. */
export type ConfirmAnswer =
  | { kind: MailKind; result: { status: string; succeeded: number; failed: unknown[] } }
  | {
      kind: "block";
      block: { value: string };
      existing: { status: string; succeeded?: number } | null;
    }
  | { kind: "unsubscribe"; result: { items: Array<{ status: string }> } };

/** `data` of the undo's answer: done, or still running in the background. */
export type UndoAnswer = { status: "UNDOING" } | { restored: number; failed: unknown[] };

export interface Outcome {
  lines: Line[];
  /** Part of it did not happen: shown as a problem, never as a success. */
  problem: boolean;
}

const ok = (...lines: Line[]): Outcome => ({ lines, problem: false });
const bad = (...lines: Line[]): Outcome => ({ lines, problem: true });

function blockOutcome(existing: { status: string; succeeded?: number } | null): Outcome {
  if (existing && ["ERROR", "BUSY", "FAILED"].includes(existing.status)) {
    return bad({ key: "assistant.mailCard.done.blockNotMoved" });
  }
  if (existing?.status === "RUNNING") return ok({ key: "assistant.mailCard.done.blockMoving" });
  const moved = existing?.succeeded ?? 0;
  return moved > 0
    ? ok({ plural: "assistant.mailCard.done.blockMoved", count: moved })
    : ok({ key: "assistant.mailCard.done.block" });
}

/** What the card says after the confirm: what really happened, failures included. */
export function confirmOutcome(answer: ConfirmAnswer): Outcome {
  if (answer.kind === "block") return blockOutcome(answer.existing);
  if (answer.kind === "unsubscribe") {
    const total = answer.result.items.length;
    const count = answer.result.items.filter((item) => item.status === "done").length;
    const line: Line = { key: "assistant.mailCard.done.unsubscribe", params: { count, total } };
    return count === total ? ok(line) : bad(line);
  }
  const { status, succeeded, failed } = answer.result;
  if (status === "RUNNING") return ok({ key: "assistant.mailCard.done.running" });
  if (succeeded === 0) return bad({ key: "assistant.mailCard.done.none" });
  const line = doneLine(answer.kind, succeeded);
  return failed.length > 0
    ? bad(line, { plural: "assistant.mailCard.done.failed", count: failed.length })
    : ok(line);
}

export function undoOutcome(answer: UndoAnswer): Outcome {
  if ("status" in answer) return ok({ key: "assistant.mailCard.undo.running" });
  return answer.failed.length > 0
    ? bad({ key: "assistant.mailCard.undo.partial" })
    : ok({ key: "assistant.mailCard.undo.done" });
}

interface Refusal {
  key: MessageKey;
  /** The card cannot be used again; a retry would get the same answer. */
  final: boolean;
}

const REFUSALS: Readonly<Record<string, Refusal>> = {
  PLAN_USED: { key: "assistant.mailCard.error.used", final: true },
  PLAN_CANCELLED: { key: "assistant.mailCard.cancelled", final: true },
  PLAN_EXPIRED: { key: "assistant.mailCard.error.expired", final: true },
  PLAN_MISMATCH: { key: "assistant.mailCard.error.changed", final: true },
  NOT_FOUND: { key: "assistant.mailCard.error.gone", final: true },
  BATCH_RUNNING: { key: "assistant.mailCard.error.busy", final: false },
  UNSUBSCRIBE_FAILED: { key: "assistant.mailCard.error.unsubscribe", final: true },
  PUBLIC_DOMAIN: { key: "assistant.mailCard.error.cannotBlock", final: true },
  OWN_ADDRESS: { key: "assistant.mailCard.error.cannotBlock", final: true },
  INVALID_VALUE: { key: "assistant.mailCard.error.cannotBlock", final: true },
  TOO_MANY_BLOCKS: { key: "assistant.mailCard.error.tooManyBlocks", final: true },
  ALREADY_UNDONE: { key: "assistant.mailCard.error.restored", final: true },
  UNDO_RUNNING: { key: "assistant.mailCard.undo.running", final: true },
  UNDO_EXPIRED: { key: "assistant.mailCard.undo.expired", final: true },
  NOT_UNDOABLE: { key: "assistant.mailCard.undo.expired", final: true },
};

/**
 * Why it did not run. Without a code we know (offline, a timeout, a 500) a
 * clean-up may have run in part, so the text says to look; a failed cancel
 * changed nothing.
 */
export function refusalOf(code: string | null, action: "run" | "cancel" = "run"): Refusal {
  const known = code ? REFUSALS[code] : undefined;
  if (known) return known;
  return {
    key:
      action === "cancel" ? "assistant.mailCard.error.cancel" : "assistant.mailCard.error.unknown",
    final: false,
  };
}
