/**
 * Chat mail actions (docs/design/mail-cleanup-actions.md, PR6): what the chat may
 * propose, who may confirm it, and the card the client renders.
 *
 * Nothing runs from the model loop. A proposal is a MailActionPlan (source CHAT,
 * or TELEGRAM for the Telegram chat) the user confirms on a card in the app
 * (POST /api/chat/mail-plans/:id/confirm) or with a Telegram button
 * (`mpl:<id>:y`). Each kind needs its own flags on top of
 * CHAT_MAIL_ACTIONS_ENABLED: while one is off the chat does not offer it and a
 * plan of that kind is not found.
 */

import {
  chatMailActionsOpenTo,
  mailSpamActionsOpenTo,
  senderBlockOpenTo,
  unsubscribeActionsOpenTo,
} from "../config.js";
import type { MailAction, MailActionSource } from "./mail-action-ledger.js";
import type { SenderBlockMode, SenderBlockScope } from "./sender-block-match.js";

export const CHAT_PLAN_KINDS = [
  "trash",
  "archive",
  "spam",
  "not_spam",
  "block",
  "unsubscribe",
] as const;
export type ChatPlanKind = (typeof CHAT_PLAN_KINDS)[number];

/** Where a chat plan was proposed, and so where it can be confirmed. */
export type ChatPlanSource = Extract<MailActionSource, "CHAT" | "TELEGRAM">;

export function isChatPlanKind(kind: string): kind is ChatPlanKind {
  return (CHAT_PLAN_KINDS as readonly string[]).includes(kind);
}

/** Whether this user's chat may propose (and confirm) this kind now. */
export function chatPlanKindOpen(userId: string, kind: ChatPlanKind): boolean {
  if (!chatMailActionsOpenTo(userId)) return false;
  switch (kind) {
    case "spam":
    case "not_spam":
      return mailSpamActionsOpenTo(userId);
    case "block":
      return senderBlockOpenTo(userId);
    case "unsubscribe":
      return unsubscribeActionsOpenTo(userId);
    default:
      return true;
  }
}

export function openChatPlanKinds(userId: string): ChatPlanKind[] {
  return CHAT_PLAN_KINDS.filter((kind) => chatPlanKindOpen(userId, kind));
}

/** Decision 11: at most this many senders on one chat unsubscribe card. */
export const MAX_CHAT_UNSUBSCRIBE_SENDERS = 20;
/** Mails a chat proposal may name by id. */
export const MAX_CHAT_EMAIL_IDS = 100;

/** The confirm card of a proposal (ChatTurnResult.mailActionDraft). Nothing ran. */
export interface MailPlanDraft {
  type: "plan";
  planId: string;
  idsHash: string;
  expiresAt: string;
  kind: ChatPlanKind;
  /** Mails the confirm acts on (a block: the existing mail it moves; an unsubscribe: its senders). */
  count: number;
  /** The user's own mailboxes the mails are in. */
  accounts: string[];
  topSenders: Array<{ address: string; count: number }>;
  sample: Array<{ id: string; from: string; subject: string; receivedAt: string }>;
  /** False only for an unsubscribe, which cannot be undone. */
  undoable: boolean;
  block?: {
    scope: SenderBlockScope;
    value: string;
    mode: SenderBlockMode;
    applyToExisting: boolean;
    /** More than 1000 existing mails: the newest 1000 move. */
    truncated: boolean;
  };
  unsubscribe?: {
    senders: Array<{ sender: string; account: string | null }>;
    /** Senders left off the card: a mailto or a link is confirmed one by one in Klorn. */
    needsConfirmation: Array<{
      sender: string;
      code: "NEEDS_CONFIRMATION" | "NO_UNSUBSCRIBE_INFO";
    }>;
    alsoArchive: boolean;
  };
}

/** The undo card (decision 6): the user's own last clean-up, restored by its one button. */
export interface MailUndoDraft {
  type: "undo";
  batchId: string;
  action: MailAction;
  count: number;
  createdAt: string;
  undoExpiresAt: string;
}

export type MailActionDraft = MailPlanDraft | MailUndoDraft;
