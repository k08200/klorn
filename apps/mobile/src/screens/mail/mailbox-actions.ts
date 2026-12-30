/**
 * Star, Archive, Move to trash, Report spam and Block sender: the actions that change the mail in the
 * user's own mailbox, unlike Done / Later / a lane move (controller.tsx).
 * They live in menus only: there is no archive gesture (founder decision
 * 2026-10-16). Hidden unless the build sets VITE_MAILBOX_ACTIONS=1; archive and
 * trash also need the server's recorded actions (/me `mailCleanup`), so every
 * move has a record and a server-side undo. Report spam and Block sender have
 * their own build switch (VITE_SPAM_BLOCK) and server flags.
 */
import { isApiError } from "../../api/client";
import type { MailMoveAnswer } from "../../api/wire";
import type { MessageKey } from "../../i18n";
import type { ActionItem } from "./sheets";

export type MailboxMove = "archive" | "trash" | "spam";

export interface MailboxHandlers {
  star: (starred: boolean) => void;
  move: (move: MailboxMove) => void;
  block: () => void;
}

export function mailboxItems(
  enabled: { star: boolean; move: boolean; spam: boolean; block: boolean },
  isStarred: boolean,
  t: (key: MessageKey) => string,
  on: MailboxHandlers,
): ActionItem[] {
  const star: ActionItem[] = [
    {
      key: "star",
      icon: "star",
      label: t(isStarred ? "mail.action.unstar" : "mail.action.star"),
      run: () => on.star(!isStarred),
    },
  ];
  const moves: ActionItem[] = [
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
  const spam: ActionItem[] = [
    {
      key: "spam",
      icon: "spam",
      label: t("mail.action.spam"),
      hint: t("mail.action.spamHint"),
      run: () => on.move("spam"),
    },
  ];
  const block: ActionItem[] = [
    { key: "block", icon: "block", label: t("mail.action.block"), run: () => on.block() },
  ];
  return [
    ...(enabled.star ? star : []),
    ...(enabled.move ? moves : []),
    ...(enabled.spam ? spam : []),
    ...(enabled.block ? block : []),
  ];
}

const MOVED: Record<MailboxMove, MessageKey> = {
  archive: "mail.archived",
  trash: "mail.trashed",
  spam: "mail.spammed",
};
const NOT_MOVED: Record<MailboxMove, MessageKey> = {
  archive: "mail.error.archive",
  trash: "mail.error.trash",
  spam: "mail.error.spam",
};
export const movedKey = (move: MailboxMove): MessageKey => MOVED[move];

export type MoveOutcome =
  | { kind: "moved"; batchId: string }
  /** Accepted, but the mailbox did not confirm yet: neither moved nor refused. */
  | { kind: "pending" }
  | { kind: "refused"; code: string | null };

export function moveOutcome(answer: MailMoveAnswer): MoveOutcome {
  const data = answer.data;
  if (data?.batchId && data.succeeded > 0) return { kind: "moved", batchId: data.batchId };
  if (data?.batchId && data.status === "RUNNING") return { kind: "pending" };
  return { kind: "refused", code: data?.failed[0]?.code ?? null };
}

/** Why the server did not move it, in words that say what state the mail is in. */
export function refusalKey(code: string | null, move: MailboxMove): MessageKey {
  switch (code) {
    case "NOT_FOUND":
    case "CHANGED":
      return "mail.error.mailboxChanged";
    case "UNSUPPORTED":
      return "mail.error.mailboxUnsupported";
    case "NOT_CONNECTED":
      return "mail.error.mailboxReconnect";
    default:
      return NOT_MOVED[move];
  }
}

/** The request itself failed. No answer means nobody knows whether it went through. */
export function moveErrorKey(err: unknown, move: MailboxMove): MessageKey {
  if (isApiError(err) && err.isOffline) return "mail.error.mailboxUnknown";
  if (isApiError(err) && err.status === 404) return "mail.error.mailboxChanged";
  return refusalKey(null, move);
}

export function starErrorKey(err: unknown): MessageKey {
  if (isApiError(err) && err.isOffline) return "mail.error.offlineAction";
  if (isApiError(err) && err.status === 404) return "mail.error.mailboxChanged";
  // 501: this provider cannot do it (routes/email-mutations.ts "unsupported").
  if (isApiError(err) && err.status === 501) return "mail.error.mailboxUnsupported";
  return "mail.error.star";
}

/**
 * One star request at a time per mail, always ending on the last tap. Without
 * it a slow or failed answer to an earlier tap could overwrite a later one.
 */
export class StarSync {
  private readonly mails = new Map<string, { saved: boolean; want: boolean }>();

  constructor(
    private readonly send: (id: string, starred: boolean) => Promise<unknown>,
    private readonly show: (id: string, starred: boolean) => void,
  ) {}

  /** Resolves once this mail is settled; rejects when the last wish was refused. */
  async set(id: string, starred: boolean): Promise<void> {
    this.show(id, starred);
    const busy = this.mails.get(id);
    if (busy) {
      busy.want = starred;
      return;
    }
    const mail = { saved: !starred, want: starred };
    this.mails.set(id, mail);
    try {
      while (mail.want !== mail.saved) {
        const sending = mail.want;
        await this.send(id, sending);
        mail.saved = sending;
      }
    } catch (err) {
      this.show(id, mail.saved);
      // The tap that failed was already taken back: the mail is as wished.
      if (mail.want !== mail.saved) throw err;
    } finally {
      this.mails.delete(id);
    }
  }
}
