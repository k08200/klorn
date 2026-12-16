"use client";

/**
 * The mail row's right-click menu (MAIL_V3, mail.md §12 W6; platform §5):
 * Open · Reply · Done · Later · Move to lane · Mark read/unread · Copy link ·
 * Ask about this · Delete · Report spam — the action registry
 * (lib/actions/mail-actions.ts) drawn by `mailMenuSections`, with the same
 * keys the list answers. Right-click (or Shift+F10 / the Menu key on a
 * focused row) on a SELECTED row acts on the whole selection and says how
 * many; on any other row it acts on that row.
 */

import type { EmailListItem, LiveTier } from "@klorn/contract";
import { useToast } from "../../../components/toast";
import { useLaneName } from "../../../components/ui/lane-chip";
import type { MenuSection } from "../../../components/ui/menu";
import { askContextForMails, mailLink } from "../../../lib/actions/ask-about";
import type { ActionAvailability } from "../../../lib/actions/mail-actions";
import { mailMenuSections, selectionHeading } from "../../../lib/actions/mail-menu";
import type { AssistantContext } from "../../../lib/chat-context";
import { useT } from "../../../lib/i18n";
import { REMINDER_KEYS, REMINDER_LABEL_KEYS, type ReminderKey } from "./reminders";

export interface RowMenu {
  label: string;
  heading?: string;
  sections: MenuSection[];
}

interface RowContextMenuOptions {
  emails: readonly EmailListItem[];
  pickedIds: ReadonlySet<string>;
  avail: Omit<ActionAvailability, "ask">;
  open: (email: EmailListItem, intent?: "reply") => void;
  archive: (emails: readonly EmailListItem[]) => void;
  remind: (email: EmailListItem, key: ReminderKey) => void;
  moveLane: (email: EmailListItem, tier: LiveTier) => void;
  setRead: (emails: readonly EmailListItem[], isRead: boolean) => void;
  trash: (emails: readonly EmailListItem[]) => void;
  spam: (emails: readonly EmailListItem[]) => void;
  /** null = the Assistant panel cannot take a context here (the entry is hidden). */
  ask: ((context: AssistantContext | null) => void) | null;
}

const REMINDERS = REMINDER_KEYS.map((key) => ({ key, labelKey: REMINDER_LABEL_KEYS[key] }));

/** The target of a right-click on `email`: the selection when it is part of it. */
export function menuTarget(
  email: EmailListItem,
  emails: readonly EmailListItem[],
  pickedIds: ReadonlySet<string>,
): EmailListItem[] {
  if (!pickedIds.has(email.id) || pickedIds.size < 2) return [email];
  return emails.filter((row) => pickedIds.has(row.id));
}

export function useRowContextMenu(
  options: RowContextMenuOptions,
): (email: EmailListItem) => RowMenu {
  const { t } = useT();
  const { toast } = useToast();
  const laneName = useLaneName();

  return (email) => {
    const target = menuTarget(email, options.emails, options.pickedIds);
    const first = target[0];
    const sections = mailMenuSections({
      mails: target,
      avail: { ...options.avail, ask: options.ask !== null },
      t,
      reminders: REMINDERS,
      laneName,
      handlers: {
        open: () => options.open(first),
        reply: () => options.open(first, "reply"),
        done: () => options.archive(target),
        later: (key) => {
          for (const mail of target) options.remind(mail, key as ReminderKey);
        },
        moveLane: (lane) => {
          for (const mail of target) {
            if (mail.tier !== null && mail.tier !== lane) options.moveLane(mail, lane);
          }
        },
        setRead: (isRead) => options.setRead(target, isRead),
        copyLink: () => {
          const link = mailLink(window.location.origin, first.id);
          navigator.clipboard?.writeText(link).then(
            () => toast(t("mailV3.action.linkCopied"), "success"),
            () => toast(t("mailV3.action.linkFailed"), "error"),
          );
        },
        askAbout: () => options.ask?.(askContextForMails(target, t)),
        delete: () => options.trash(target),
        spam: () => options.spam(target),
      },
    });
    return {
      label: t("mailV3.action.menu"),
      heading: selectionHeading(target.length, t),
      sections,
    };
  };
}
