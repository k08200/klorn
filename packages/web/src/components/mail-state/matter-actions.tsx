"use client";

import type { EmailListItem, MailState } from "@klorn/contract";
import { entriesBlockedReason, type MailEntry } from "../../app/email/_v2/mail-cleanup-model";
import {
  REMINDER_KEYS,
  REMINDER_LABEL_KEYS,
  type ReminderKey,
} from "../../app/email/_v2/reminders";
import { useT } from "../../lib/i18n";
import { MAIL_STATES, STATE_NAME_KEY } from "../../lib/mail-state";
import { Icon, Icons } from "../icons";
import Button from "../ui/button";
import { Menu, type MenuSection } from "../ui/menu";
import { Sheet } from "../ui/sheet";
import { StateGlyph } from "./state-glyph";

export interface MatterHandlers {
  move: (emails: readonly EmailListItem[], state: MailState) => void;
  later: (email: EmailListItem, key: ReminderKey) => void;
  setRead: (emails: readonly EmailListItem[], isRead: boolean) => void;
  archive: (emails: readonly EmailListItem[]) => void;
  entriesFor: (email: EmailListItem) => readonly MailEntry[];
  runEntry: (entry: MailEntry, email: EmailListItem) => void;
  isDemo: boolean;
  busy: boolean;
}

/** The four states as a menu's choices, the present one marked. */
export function useStateItems() {
  const { t } = useT();
  return (current: string | null, onMove: (state: MailState) => void): MenuSection => ({
    id: "state",
    heading: t("state.move"),
    items: MAIL_STATES.map((state) => ({
      id: state,
      label: t(STATE_NAME_KEY[state]),
      leading: <StateGlyph state={state} size={16} />,
      kind: "radio" as const,
      checked: current === state,
      onSelect: () => {
        if (current !== state) onMove(state);
      },
    })),
  });
}

/**
 * Everything that can be done with a matter from a list, once: the row's menu, the
 * right-click menu and the sheet a swipe opens are drawn from this.
 */
export function useMatterSections(on: MatterHandlers) {
  const { t } = useT();
  const stateItems = useStateItems();
  return (email: EmailListItem): MenuSection[] => {
    const entries = on.entriesFor(email);
    const blockedKey = entriesBlockedReason({ isDemo: on.isDemo, needsReconnect: false });
    return [
      stateItems(email.mailState?.state ?? null, (state) => on.move([email], state)),
      {
        id: "later",
        heading: t("mailV2.list.remind"),
        items: REMINDER_KEYS.map((key) => ({
          id: key,
          label: t(REMINDER_LABEL_KEYS[key]),
          disabled: on.busy,
          onSelect: () => on.later(email, key),
        })),
      },
      {
        id: "mail",
        heading: blockedKey ? t(blockedKey) : undefined,
        items: [
          {
            id: "read",
            label: t(email.isRead ? "mailV2.row.markUnread" : "mailV2.row.markRead"),
            disabled: on.busy,
            onSelect: () => on.setRead([email], !email.isRead),
          },
          {
            id: "archive",
            label: t("mailV2.row.archive"),
            disabled: on.busy || on.isDemo,
            onSelect: () => on.archive([email]),
          },
          ...entries.map((entry) => ({
            id: entry.id,
            label: t(entry.labelKey),
            disabled: on.busy || blockedKey !== null,
            destructive: entry.destructive,
            onSelect: () => on.runEntry(entry, email),
          })),
        ],
      },
    ];
  };
}

/** With a mouse or the keyboard: Done, Later and the rest, over the row's end. */
export function MatterActions({
  email,
  on,
  sections,
  side,
}: {
  email: EmailListItem;
  on: MatterHandlers;
  sections: MenuSection[];
  side: "top" | "bottom";
}) {
  const { t } = useT();
  const done = email.mailState?.state === "done";
  const [, later] = sections;
  return (
    <>
      {!done && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t(STATE_NAME_KEY.done)}
          title={t(STATE_NAME_KEY.done)}
          onClick={() => on.move([email], "done")}
        >
          <Icon icon={Icons.done} size={20} />
        </Button>
      )}
      <Menu
        label={t("mailV2.reader.later")}
        variant="icon"
        align="end"
        side={side}
        disabled={on.busy}
        sections={[later]}
      >
        <Icon icon={Icons.later} size={20} />
      </Menu>
      <Menu
        label={t("mailV2.more.label")}
        variant="icon"
        align="end"
        side={side}
        sections={sections}
      >
        <Icon icon={Icons.more} size={20} />
      </Menu>
    </>
  );
}

/** On a phone: the same list in a sheet from below. */
export function MatterSheet({
  email,
  sections,
  onClose,
}: {
  email: EmailListItem | null;
  sections: MenuSection[];
  onClose: () => void;
}) {
  const { t } = useT();
  return (
    <Sheet
      open={email !== null}
      onClose={onClose}
      title={t("state.move.title")}
      description={email?.subject || undefined}
      closeLabel={t("mailV2.dismiss")}
      handle
    >
      {sections.map((section) => (
        <section key={section.id} aria-label={section.heading} className="ms-sheet-part">
          {section.id !== "state" && section.heading && <h3>{section.heading}</h3>}
          <ul>
            {section.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={item.kind === "radio" ? item.checked === true : undefined}
                  disabled={item.disabled}
                  data-danger={item.destructive || undefined}
                  className="focus-ring"
                  onClick={() => {
                    // Close first: the button that opened it may leave with the row.
                    onClose();
                    item.onSelect?.();
                  }}
                >
                  {item.leading}
                  <span>{item.label}</span>
                  {item.checked && <Icon icon={Icons.check} size={20} className="ml-auto" />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Sheet>
  );
}
