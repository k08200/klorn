/**
 * Star, Archive and Move to trash: the actions that change the mail in the
 * user's own mailbox, unlike Done / Later / a lane move (controller.tsx).
 * They live in menus only: there is no archive gesture (founder decision
 * 2026-10-16). Hidden unless the build sets VITE_MAILBOX_ACTIONS=1.
 */
import { isApiError } from "../../api/client";
import type { MessageKey } from "../../i18n";
import type { ActionItem } from "./sheets";

export type MailboxMove = "archive" | "trash";

export interface MailboxHandlers {
  star: (starred: boolean) => void;
  move: (move: MailboxMove) => void;
}

export function mailboxItems(
  enabled: boolean,
  isStarred: boolean,
  t: (key: MessageKey) => string,
  on: MailboxHandlers,
): ActionItem[] {
  if (!enabled) return [];
  return [
    {
      key: "star",
      icon: "star",
      label: t(isStarred ? "mail.action.unstar" : "mail.action.star"),
      run: () => on.star(!isStarred),
    },
    {
      key: "archive",
      icon: "archive",
      label: t("mail.action.archive"),
      hint: t("mail.action.archiveHint"),
      run: () => on.move("archive"),
    },
    {
      key: "trash",
      icon: "trash",
      label: t("mail.action.trash"),
      hint: t("mail.action.trashHint"),
      run: () => on.move("trash"),
    },
  ];
}

/** Why a mailbox action failed, in words that say what state the mail is in. */
export function mailboxErrorKey(err: unknown, action: MailboxMove | "star"): MessageKey {
  if (isApiError(err) && err.isOffline) return "mail.error.offlineAction";
  // 501: this provider cannot do it (routes/email-mutations.ts "unsupported").
  if (isApiError(err) && err.status === 501) return "mail.error.mailboxUnsupported";
  if (action === "star") return "mail.error.star";
  return action === "archive" ? "mail.error.archive" : "mail.error.trash";
}
