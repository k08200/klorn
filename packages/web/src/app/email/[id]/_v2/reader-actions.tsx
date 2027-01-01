"use client";

/**
 * Mail v2 reader actions (productization plan §1/§3, P5b). One set of actions,
 * two layouts: a row under the header from 600px, and on a phone (mobile
 * redesign PR3, MB1, LOCKED 2026-11-14) a bottom bar — Reply, Later, Done —
 * with the rest (lanes, the other reminders, read state, star, delete) in the
 * top bar's More menu. With `user.unsubscribeActions` (PR5) Unsubscribe sits in
 * the header beside the sender for list mail (reader-header.tsx), not in More. Every action is one the
 * reader already had; this file only arranges them. An action that cannot run
 * says why (demo mail, a mail with no lane yet, an account that needs
 * reconnecting) instead of silently doing nothing.
 *
 * MAIL_CLEANUP (mail-cleanup-actions PR3): More's last items are the mail's
 * clean-up entries (mail-cleanup-model.ts `mailEntries`: Report spam, or Not
 * spam / Keep in spam, then Delete, destructive last) instead of the lone
 * Delete. The phone bottom bar stays Reply · Later · Done. That entry list is
 * where the sender-block and unsubscribe PRs add theirs.
 */

import type { LiveTier, MailState, ShownMailState } from "@klorn/contract";
import { useEffect, useRef, useState } from "react";
import { Icon, Icons } from "../../../../components/icons";
import { useStateItems } from "../../../../components/mail-state/matter-actions";
import Button from "../../../../components/ui/button";
import { useLaneName } from "../../../../components/ui/lane-chip";
import { Menu, type MenuSection } from "../../../../components/ui/menu";
import { useAuth } from "../../../../lib/auth";
import { useT } from "../../../../lib/i18n";
import { isFreeUser } from "../../../../lib/pro-moments";
import { CORE_TIERS } from "../../../../lib/tiers";
import {
  ArchiveIcon,
  ClockIcon,
  ForwardIcon,
  MoreIcon,
  ReplyIcon,
  TrashIcon,
} from "../../_v2/icons";
import { entriesBlockedReason, type MailEntry } from "../../_v2/mail-cleanup-model";
import { LANE_DOT } from "../../_v2/mail-header";
import { REMINDER_KEYS, REMINDER_LABEL_KEYS, type ReminderKey } from "../../_v2/reminders";
import type { EmailDetail } from "../types";

export interface ReaderActionsProps {
  email: EmailDetail;
  /** The recorded lane; null while unsorted or while the context is loading. */
  tier: LiveTier | null;
  /** The legacy reader's busy key ("archive", "read", …); null when idle. */
  busy: string | null;
  reminderBusy: boolean;
  isDemo: boolean;
  accountNeedsReconnect: boolean;
  /** Name the keys in the tooltips (KEYBOARD_TRIAGE). */
  keyboardTriage: boolean;
  onReply: () => void;
  /** Absent when nobody else is on the mail (or Reply all is off). */
  onReplyAll?: () => void;
  /** Absent when this mail cannot be forwarded: nothing is shown then. */
  onForward?: () => void;
  onDraft: () => void;
  drafting: boolean;
  onArchive: () => void;
  onDelete: () => void;
  /** MAIL_CLEANUP: the mail's clean-up entries; absent (the lone Delete) while off. */
  mailEntries?: readonly MailEntry[];
  onMailEntry?: (entry: MailEntry) => void;
  onToggleRead: () => void;
  onToggleStar: () => void;
  onUnsubscribe: () => void;
  /** PR5 (`user.unsubscribeActions`): Unsubscribe sits in the header, not in More. */
  unsubscribeInHeader: boolean;
  onRemind: (key: ReminderKey) => void;
  onMoveLane: (lane: LiveTier) => void;
  /**
   * FOUR_STATES_ENABLED: Done moves the matter to Done and leaves the mailbox as it is;
   * Archive is an entry in More. The lanes are not offered.
   */
  states?: { current: ShownMailState | null; move: (state: MailState) => void };
}

const ICON_WHEN_NARROW = "@max-xl:w-9 @max-xl:gap-0 @max-xl:px-0 @max-xl:pointer-coarse:w-11";
const WORD_WHEN_WIDE = "@max-xl:sr-only";
const ROW_BUTTONS: ReadonlySet<string> = new Set(["forward", "trash", "delete"]);

function useReaderMenus(props: ReaderActionsProps) {
  const { email, tier, isDemo } = props;
  const { t } = useT();
  const laneName = useLaneName();
  const idle = props.busy === null;
  const laneBlocked = isDemo ? t("keys.reason.demo") : tier ? null : t("keys.reason.notClassified");

  const lanes: MenuSection = {
    id: "lanes",
    // The heading doubles as the reason when lanes cannot be changed.
    heading: laneBlocked ?? t("mailV2.reader.moveTo"),
    items: CORE_TIERS.map((lane) => ({
      id: lane,
      label: laneName(lane),
      leading: <span aria-hidden="true" className={`size-2 rounded-full ${LANE_DOT[lane]}`} />,
      kind: "radio" as const,
      checked: tier === lane,
      disabled: laneBlocked !== null,
      onSelect: () => {
        if (lane !== tier) props.onMoveLane(lane);
      },
    })),
  };

  const stateItems = useStateItems();
  const move: MenuSection = props.states
    ? stateItems(props.states.current, props.states.move)
    : lanes;

  const remind: MenuSection = {
    id: "remind",
    heading: t("mailV2.list.remind"),
    items: REMINDER_KEYS.map((key) => ({
      id: key,
      label: t(REMINDER_LABEL_KEYS[key]),
      disabled: isDemo || props.reminderBusy,
      onSelect: () => props.onRemind(key),
    })),
  };

  const entriesBlocked = entriesBlockedReason({
    isDemo,
    needsReconnect: props.accountNeedsReconnect,
  });
  const cleanupItems = props.mailEntries?.length
    ? props.mailEntries.map((entry) => ({
        id: entry.id,
        label: t(entry.labelKey),
        // A blocked entry says why (demo mail, an account to reconnect).
        hint: entriesBlocked ? t(entriesBlocked) : undefined,
        disabled: entriesBlocked !== null || !idle,
        onSelect: () => props.onMailEntry?.(entry),
      }))
    : [
        {
          id: "delete",
          label: t("common.delete"),
          disabled: isDemo || !idle,
          onSelect: props.onDelete,
        },
      ];

  const more: MenuSection = {
    id: "more",
    items: [
      ...(props.onReplyAll
        ? [
            {
              id: "reply-all",
              label: t("replyAll.action"),
              disabled: isDemo,
              onSelect: props.onReplyAll,
            },
          ]
        : []),
      ...(props.onForward
        ? [
            {
              id: "forward",
              label: t("keys.forward"),
              disabled: isDemo || props.accountNeedsReconnect,
              hint: props.accountNeedsReconnect ? t("forward.reconnect") : undefined,
              onSelect: props.onForward,
            },
          ]
        : []),
      ...(props.states
        ? [
            {
              id: "archive",
              label: t("mailV2.row.archive"),
              disabled: isDemo || props.accountNeedsReconnect || !idle,
              hint: props.accountNeedsReconnect ? t("mailV2.reader.reconnectToArchive") : undefined,
              onSelect: props.onArchive,
            },
          ]
        : []),
      {
        id: "read",
        label: t(email.isRead ? "mailV2.row.markUnread" : "mailV2.row.markRead"),
        disabled: isDemo || !idle,
        onSelect: props.onToggleRead,
      },
      {
        id: "star",
        label: t(
          email.isStarred ? "emailDetail.toolbar.action.unstar" : "emailDetail.toolbar.action.star",
        ),
        disabled: isDemo || !idle,
        onSelect: props.onToggleStar,
      },
      ...(email.unsubscribe && !props.unsubscribeInHeader
        ? [
            {
              id: "unsubscribe",
              label: t("emailDetail.toolbar.action.unsubscribe"),
              disabled: isDemo || !idle,
              onSelect: props.onUnsubscribe,
            },
          ]
        : []),
      ...cleanupItems,
    ],
  };

  // From 768px Forward and Delete are buttons of their own, so More does not repeat them.
  const rowMore: MenuSection = {
    ...more,
    items: props.states ? more.items : more.items.filter((item) => !ROW_BUTTONS.has(item.id)),
  };

  const deleteBlocked = entriesBlocked ? t(entriesBlocked) : null;
  const archiveBlocked = isDemo
    ? t("keys.reason.demo")
    : props.accountNeedsReconnect
      ? t("mailV2.reader.reconnectToArchive")
      : null;
  const hint = (label: string, key: string) => (props.keyboardTriage ? `${label} (${key})` : label);

  return { lanes, move, remind, more, rowMore, archiveBlocked, deleteBlocked, idle, hint };
}

const FORWARD_REASON_ID = "reader-forward-reason";
const ARCHIVE_REASON_ID = "reader-archive-reason";
const DELETE_REASON_ID = "reader-delete-reason";

/** Below this the glass row keeps Reply, Later and Done; the rest is in More. */
const FEW_BELOW = 500;
function useNarrow(ref: React.RefObject<HTMLElement | null>, on: boolean): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const seen = new ResizeObserver(() => {
      if (el.offsetWidth > 0) setNarrow(el.offsetWidth < FEW_BELOW);
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [ref, on]);
  return on && narrow;
}

/**
 * The lane control for the header's lane line (Reader.dc): a chip that opens
 * the five lanes. "Move to lane" never names the current lane on the chip;
 * the menu marks it.
 */
export function ReaderLaneMenu(props: ReaderActionsProps) {
  const { t } = useT();
  const { lanes } = useReaderMenus(props);
  return (
    <Menu label={t("mailV2.reader.moveTo")} align="end-from-md" tall="phone" sections={[lanes]}>
      {t("mailV2.reader.moveTo")}
    </Menu>
  );
}

function KeyHint({ k, onAccent = false }: { k: string; onAccent?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`rounded-chip border px-1 font-sans text-role-caption leading-4 @max-xl:hidden ${
        onAccent ? "border-accent-solid-ink/40" : "border-line-strong text-ink-muted"
      }`}
    >
      {k}
    </span>
  );
}

/**
 * From 768px: the actions in a row under the header (Reader.dc): Reply as the
 * one primary, then Forward (only when offered), Draft with Klorn, Later, Done
 * and Delete as secondary, then the overflow. Done is the archive; Later sets a
 * reminder.
 */
export function ReaderActionsRow(props: ReaderActionsProps) {
  return props.states ? <StateActions {...props} place="row" /> : <LaneActionsRow {...props} />;
}

/** With the four states: Reply, Done, Later and More, above the mail or at the phone's foot. */
function StateActions(props: ReaderActionsProps & { place: "row" | "bar" }) {
  const { t } = useT();
  const { move, remind, more, hint } = useReaderMenus(props);
  const { states, isDemo, place } = props;
  const bar = place === "bar";
  const size = bar ? "lg" : "md";
  const done = states?.current === "done";
  const buttons = (
    <>
      <Button
        variant="primary"
        size={size}
        icon={<ReplyIcon />}
        title={hint(t("keys.reply"), "R")}
        onClick={props.onReply}
      >
        {t("keys.reply")}
      </Button>
      <Button
        variant="secondary"
        size={size}
        icon={<Icon icon={done ? Icons.undo : Icons.done} size={20} />}
        title={isDemo ? t("keys.reason.demo") : done ? undefined : hint(t("state.name.done"), "E")}
        disabled={isDemo}
        onClick={() => states?.move(done ? "mine" : "done")}
      >
        {t(done ? "state.name.mine" : "state.name.done")}
      </Button>
      <Menu
        label={t("mailV2.list.remind")}
        variant="secondary"
        side={bar ? "top" : undefined}
        sections={[remind]}
      >
        <span className="ms-foot-word">
          <ClockIcon />
          {t("mailV2.reader.later")}
        </span>
      </Menu>
      <Menu
        label={t("mailV2.more.label")}
        variant="secondaryIcon"
        align="end"
        side={bar ? "top" : undefined}
        tall
        scroll
        sections={[move, more]}
      >
        <MoreIcon />
      </Menu>
    </>
  );
  if (bar) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a toolbar groups actions; <menu>/<fieldset> are not that
      <div
        role="toolbar"
        aria-label={t("mailV2.reader.actions")}
        data-float="bar"
        className="ms-foot rail:hidden"
      >
        {buttons}
      </div>
    );
  }
  return (
    <div data-float="row" className="max-rail:hidden">
      {/* biome-ignore lint/a11y/useSemanticElements: a toolbar groups actions; <menu>/<fieldset> are not that */}
      <div
        role="toolbar"
        aria-label={t("mailV2.reader.actions")}
        data-float="group"
        className="flex items-center gap-2"
      >
        {buttons}
      </div>
    </div>
  );
}

function LaneActionsRow(props: ReaderActionsProps) {
  const { t } = useT();
  const { remind, more, rowMore, archiveBlocked, deleteBlocked, idle, hint } =
    useReaderMenus(props);
  // Paid-launch B3: a Free user sees that drafting is Pro before clicking;
  // the click opens the trial offer in the reply area.
  const { user } = useAuth();
  const draftPro = isFreeUser(user);
  const draftLabel = t(draftPro ? "proOffer.draftReply" : "mailV2.reader.draftWithKlorn");
  const forwardBlocked = props.accountNeedsReconnect ? t("forward.reconnect") : null;
  const row = useRef<HTMLDivElement>(null);
  const few = useNarrow(row, user?.liquidGlass === true);
  const fewMore: MenuSection = {
    ...more,
    items: [
      {
        id: "draft",
        label: draftLabel,
        disabled: props.isDemo || props.drafting,
        onSelect: props.onDraft,
      },
      ...more.items,
    ],
  };
  return (
    // The row is as wide as the reader column, not the window: below 36rem Forward
    // and Delete show their icons alone and no key is drawn, so it stays one
    // line beside the list. The z-index keeps its menus over the mail (a container
    // is a stacking context). Without Forward the row fits as it is: no container.
    <div
      ref={row}
      data-float="row"
      className={`max-rail:hidden ${props.onForward ? "@container relative z-20" : ""}`}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a toolbar groups actions; <menu>/<fieldset> are not that */}
      <div
        role="toolbar"
        aria-label={t("mailV2.reader.actions")}
        data-float="group"
        className="flex flex-wrap items-center gap-2 @max-xl:gap-1.5"
      >
        <Button variant="primary" title={hint(t("keys.reply"), "R")} onClick={props.onReply}>
          {t("keys.reply")}
          {props.keyboardTriage && <KeyHint k="R" onAccent />}
        </Button>
        {!few && props.onForward && (
          <Button
            variant="secondary"
            className={ICON_WHEN_NARROW}
            icon={<ForwardIcon />}
            title={forwardBlocked ?? hint(t("keys.forward"), "F")}
            aria-describedby={forwardBlocked ? FORWARD_REASON_ID : undefined}
            disabled={forwardBlocked !== null}
            onClick={props.onForward}
          >
            <span className={WORD_WHEN_WIDE}>{t("keys.forward")}</span>
          </Button>
        )}
        {!few && props.onForward && forwardBlocked && (
          <span id={FORWARD_REASON_ID} className="sr-only">
            {forwardBlocked}
          </span>
        )}
        {!few && (
          <Button
            variant="secondary"
            disabled={props.isDemo}
            loading={props.drafting}
            onClick={props.onDraft}
          >
            {draftLabel}
          </Button>
        )}
        <Menu label={t("mailV2.list.remind")} variant="secondary" sections={[remind]}>
          {t("mailV2.reader.later")}
        </Menu>
        <Button
          variant="secondary"
          title={archiveBlocked ?? hint(t("mailV2.row.archive"), "E")}
          aria-describedby={archiveBlocked ? ARCHIVE_REASON_ID : undefined}
          disabled={archiveBlocked !== null || !idle}
          loading={props.busy === "archive"}
          onClick={props.onArchive}
        >
          {t("mailV2.reader.done")}
          {props.keyboardTriage && <KeyHint k="E" />}
        </Button>
        {archiveBlocked && (
          <span id={ARCHIVE_REASON_ID} className="sr-only">
            {archiveBlocked}
          </span>
        )}
        {!few && (
          <Button
            variant="secondary"
            className={ICON_WHEN_NARROW}
            icon={<TrashIcon />}
            title={deleteBlocked ?? t("common.delete")}
            aria-describedby={deleteBlocked ? DELETE_REASON_ID : undefined}
            disabled={deleteBlocked !== null || !idle}
            loading={props.busy === "delete"}
            onClick={props.onDelete}
          >
            <span className={WORD_WHEN_WIDE}>{t("common.delete")}</span>
          </Button>
        )}
        {!few && deleteBlocked && (
          <span id={DELETE_REASON_ID} className="sr-only">
            {deleteBlocked}
          </span>
        )}
        <Menu
          label={t("mailV2.more.label")}
          variant="secondaryIcon"
          align="end"
          sections={[few ? fewMore : rowMore]}
        >
          <MoreIcon />
        </Menu>
      </div>
    </div>
  );
}

/** Later from the phone bar: one tap, the reader's first reminder choice. */
const QUICK_LATER: ReminderKey = "later-today";

/**
 * Below 600px: the reader is full screen (no tab bar, no floating assistant
 * button), so Reply, Later and Done sit on the bottom edge above the
 * home-indicator inset, full width, 44px each. Later is one tap (later
 * today, POST /api/email/:id/later); the other times are in More.
 */
export function ReaderBottomBar(props: ReaderActionsProps) {
  return props.states ? <StateActions {...props} place="bar" /> : <LaneBottomBar {...props} />;
}

function LaneBottomBar(props: ReaderActionsProps) {
  const { t } = useT();
  const { archiveBlocked, idle } = useReaderMenus(props);
  const laterBlocked = props.isDemo ? t("keys.reason.demo") : null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a toolbar groups actions; <menu>/<fieldset> are not that
    <div
      role="toolbar"
      aria-label={t("mailV2.reader.actions")}
      data-float="bar"
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-[1.4fr_1fr_1fr] gap-2 border-t border-line bg-surface-panel/95 px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-menu rail:hidden backdrop-blur-xl"
    >
      <Button
        variant="primary"
        size="lg"
        icon={<ReplyIcon />}
        onClick={props.onReply}
        className="px-3"
      >
        {t("keys.reply")}
      </Button>
      <Button
        variant="secondary"
        size="lg"
        icon={<ClockIcon />}
        title={laterBlocked ?? t(REMINDER_LABEL_KEYS[QUICK_LATER])}
        disabled={laterBlocked !== null || props.reminderBusy}
        loading={props.reminderBusy}
        onClick={() => props.onRemind(QUICK_LATER)}
        className="px-3"
      >
        {t("mailV2.reader.later")}
      </Button>
      <Button
        variant="secondary"
        size="lg"
        icon={<ArchiveIcon />}
        title={archiveBlocked ?? undefined}
        disabled={archiveBlocked !== null || !idle}
        loading={props.busy === "archive"}
        onClick={props.onArchive}
        className="px-3"
      >
        {t("mailV2.reader.done")}
      </Button>
    </div>
  );
}

/** The phone's More (in the reader's top bar): lanes, every reminder, the rest. */
export function ReaderPhoneMore(props: ReaderActionsProps) {
  const { t } = useT();
  const { lanes, remind, more } = useReaderMenus(props);
  return (
    <Menu
      label={t("mailV2.more.label")}
      variant="icon"
      align="end"
      tall
      scroll
      sections={[remind, lanes, more]}
    >
      <MoreIcon />
    </Menu>
  );
}
