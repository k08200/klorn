/**
 * The mail action registry, drawn as menu sections (platform-design-system.md
 * §5): the right-click menu of a row, a selection and the reader all come
 * from here, in registry order, each item with its registry shortcut. The
 * result is what `ContextMenu` / `Menu` take (`MenuSection[]`).
 *
 * Pure (type-only import of the menu shape): pinned by the api vitest suite.
 */

import type { MenuItem, MenuSection } from "../../components/ui/menu";
import {
  ACTION_SECTION_ORDER,
  type ActionAvailability,
  type ActionMail,
  type ActionSection,
  actionShortcut,
  actionsFor,
  laneShortcut,
  type MailActionId,
  MOVE_LANES,
} from "./mail-actions";

type Lane = (typeof MOVE_LANES)[number];

/** What each action does for the target the menu was opened on. */
export interface MailMenuHandlers {
  open: () => void;
  reply: () => void;
  /** Only where `avail.forward` can be true (the reader). */
  forward?: () => void;
  done: () => void;
  /** One reminder choice (the keys of `reminders`). */
  later: (key: string) => void;
  moveLane: (lane: Lane) => void;
  /** `true` = mark read. */
  setRead: (isRead: boolean) => void;
  copyLink: () => void;
  askAbout: () => void;
  delete: () => void;
  spam: () => void;
}

export interface MailMenuInput {
  mails: readonly ActionMail[];
  avail: ActionAvailability;
  t: (key: string, vars?: Record<string, string>) => string;
  handlers: MailMenuHandlers;
  /** The Later choices, in order; the first is the one `h` runs. */
  reminders: ReadonlyArray<{ key: string; labelKey: string }>;
  laneName: (lane: Lane) => string;
  /** Actions this surface does not offer (the reader has no "Open"). */
  exclude?: readonly MailActionId[];
}

/**
 * Mark read when any target mail is unread, otherwise mark unread — the same
 * rule for one mail and a selection.
 */
export function readTarget(mails: readonly ActionMail[]): boolean {
  return mails.some((mail) => !mail.isRead);
}

export function mailMenuSections(input: MailMenuInput): MenuSection[] {
  const { mails, avail, t, handlers } = input;
  const offered = actionsFor("context", mails, avail).filter(
    ({ def }) => !input.exclude?.includes(def.id),
  );
  const sections = new Map<ActionSection, MenuItem[]>();
  const push = (section: ActionSection, item: MenuItem) =>
    sections.set(section, [...(sections.get(section) ?? []), item]);
  const single = mails.length === 1 ? mails[0] : null;

  for (const { def, state } of offered) {
    const off = state.kind === "disabled";
    const reason = off ? t(state.reasonKey) : undefined;
    const base = {
      disabled: off,
      hint: reason,
      shortcut: actionShortcut(def.id),
      destructive: def.destructive,
    };
    if (def.id === "later") {
      input.reminders.forEach((reminder, index) => {
        push("later", {
          ...base,
          id: `later.${reminder.key}`,
          label: t(reminder.labelKey),
          // Only the quick choice has the key (`h`).
          shortcut: index === 0 ? base.shortcut : undefined,
          onSelect: () => handlers.later(reminder.key),
        });
      });
      continue;
    }
    if (def.id === "moveLane") {
      for (const lane of MOVE_LANES) {
        push("lane", {
          ...base,
          id: `lane.${lane}`,
          label: input.laneName(lane),
          kind: single ? "radio" : "action",
          checked: single ? single.tier === lane : undefined,
          shortcut: laneShortcut(lane),
          onSelect: () => handlers.moveLane(lane),
        });
      }
      continue;
    }
    const label =
      def.id === "toggleRead"
        ? t(readTarget(mails) ? "mailV2.row.markRead" : "mailV2.row.markUnread")
        : t(def.labelKey);
    push(def.section, { ...base, id: def.id, label, onSelect: runner(def.id, mails, handlers) });
  }

  return ACTION_SECTION_ORDER.flatMap((section): MenuSection[] => {
    const items = sections.get(section);
    if (!items || items.length === 0) return [];
    const heading =
      section === "later"
        ? t("mailV2.reader.later")
        : section === "lane"
          ? t("mailV2.reader.moveTo")
          : undefined;
    return [{ id: section, heading, items }];
  });
}

function runner(
  id: MailActionId,
  mails: readonly ActionMail[],
  handlers: MailMenuHandlers,
): () => void {
  switch (id) {
    case "toggleRead":
      return () => handlers.setRead(readTarget(mails));
    case "open":
      return handlers.open;
    case "reply":
      return handlers.reply;
    case "forward":
      return handlers.forward ?? (() => {});
    case "done":
      return handlers.done;
    case "copyLink":
      return handlers.copyLink;
    case "askAbout":
      return handlers.askAbout;
    case "delete":
      return handlers.delete;
    case "spam":
      return handlers.spam;
    default:
      return () => {};
  }
}

/** The heading of a selection's menu ("3 selected"); none for one mail. */
export function selectionHeading(
  count: number,
  t: (key: string, vars?: Record<string, string>) => string,
): string | undefined {
  return count > 1 ? t("mailV3.action.selected", { count: String(count) }) : undefined;
}
