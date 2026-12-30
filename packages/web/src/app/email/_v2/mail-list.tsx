"use client";

/**
 * Mail v2 rows and list states (productization plan §1/§2, P5).
 *
 * One-badge rule: a row is the P2 MailRow — sender, subject, snippet, time,
 * LaneChip (or a neutral "Sorting…" while the judge has not assigned a lane),
 * SourceBadge, unread dot, attachment glyph. Needs-reply, priority,
 * category, candidate and the reason are not on the row; they belong to the
 * reader header. Inside one lane the chip would repeat the selected segment on
 * every row, so it shows only where the view mixes lanes (model.rowLane).
 *
 * A row's controls are siblings of its link, never inside it: a select
 * checkbox over the unread dot (hover / focus, or pinned while a selection is
 * in progress; Shift extends the range) and the trailing actions — lane,
 * remind, read state, archive.
 *
 * On touch a row also swipes (P10; directions from the mobile redesign PR3,
 * MB1, LOCKED 2026-11-14): right is Done (the archive), left is Later (a
 * reminder later today, POST /api/email/:id/later). Both read the same plan
 * as the row's own actions (row-actions.ts), so a swipe never offers what a
 * button cannot reach, and a blocked action says why instead of doing
 * nothing. On a touch screen (hover: none) the hover overlay never shows, so
 * the row keeps one 44px "More actions" button with Later, Done, read state,
 * Select, the other reminders and the lanes.
 *
 * The row is MailRow's `brief` variant: a monogram, the sender and time, the
 * subject, and why the mail is in its lane by the notification center's rule
 * (pushWhy: a verified quote, else "Klorn's call · …", plain text only).
 *
 * With MAIL_CLEANUP on (PR3) a row also carries its clean-up entries
 * (mail-cleanup-model.ts `mailEntries`): a "More actions" menu after the row's
 * own buttons with a mouse, the end of the action sheet on touch. Off, no
 * entries are passed and the row is as it was.
 */

import type { EmailListItem, EmailThreadRow, LiveTier } from "@klorn/contract";
import { useEffect, useRef, useState } from "react";
import { DueChipView } from "../../../components/mail/due-chip";
import { dueChipFor } from "../../../components/mail/due-chip-model";
import { MailRowV3 } from "../../../components/mail/mail-row-v3";
import { MailTableRow } from "../../../components/mail/mail-table-row";
import {
  type AccountChipInfo,
  chipFor,
  type RowDensity,
  showsAccountChip,
} from "../../../components/mail/mail-v3-model";
import type { PeopleState } from "../../../components/people-home/people-state";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import { ContextMenu } from "../../../components/ui/context-menu";
import EmptyState from "../../../components/ui/empty-state";
import { MailRow, type MailRowWhy } from "../../../components/ui/mail-row";
import { Menu, type MenuSection } from "../../../components/ui/menu";
import { MailRowSkeleton, SkeletonGroup } from "../../../components/ui/skeleton";
import { SwipeRow } from "../../../components/ui/swipe-row";
import { actionShortcut, actionTitle } from "../../../lib/actions/mail-actions";
import { hotkeyCaps } from "../../../lib/hotkeys";
import { useT } from "../../../lib/i18n";
import { isPersonMail } from "../../../lib/person-mail";
import { usePlatform } from "../../../lib/platform";
import { CORE_TIERS } from "../../../lib/tiers";
import { pushWhy } from "../../today/brief-model";
import { TRIAGE_ROW_ATTR } from "../use-list-triage";
import {
  ArchiveIcon,
  ClockIcon,
  InboxIcon,
  LanesIcon,
  MoreIcon,
  ReadIcon,
  UnreadIcon,
} from "./icons";
import { entriesBlockedReason, type MailEntry } from "./mail-cleanup-model";
import { LANE_DOT } from "./mail-header";
import {
  type AccountOption,
  formatRowTime,
  isNarrowed,
  type LaneView,
  type ListView,
  readerQueue,
  rowAccount,
  rowLane,
  senderName,
} from "./model";
import { REMINDER_KEYS, REMINDER_LABEL_KEYS, type ReminderKey } from "./reminders";
import { QUICK_LATER, RowActionSheet, type RowActionTarget } from "./row-action-sheet";
import { type RowActionPlan, rowActionPlan } from "./row-actions";
import type { RowMenu } from "./row-context-menu";
import type { RowDragProps } from "./use-row-drag";

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f", "g", "h"];
/** Start loading the next page this far before the end scrolls into view. */
const PRELOAD_MARGIN = "400px";

/** The cursor row carries an accent bar as well as the tint: tint alone is not a 3:1 indicator. */
const PICKED_CLASS = "bg-state-info-bg";
/**
 * The last rows open their menus upward: the lane menu is ~260px, more than
 * the space left under the final rows, and on a phone the fixed tab bar would
 * cover what runs past the end of the list.
 */
const MENU_UP_ROWS = 3;

interface TimeContext {
  now: Date;
  locale: string;
  timeZone: string;
}

interface MailRowsProps {
  emails: readonly EmailListItem[];
  /** The split view's list column (280–440px): 14px subjects. */
  compact?: boolean;
  view: ListView;
  accounts: readonly AccountOption[];
  time: TimeContext;
  cursorId: string | null;
  pickedIds: ReadonlySet<string>;
  /** Demo rows cannot be changed, so they offer no actions. */
  readOnly: boolean;
  busy: boolean;
  onArchive: (email: EmailListItem) => void;
  onSetRead: (email: EmailListItem, isRead: boolean) => void;
  onRemind: (email: EmailListItem, key: ReminderKey) => void;
  /** Reclassify only (use-lane-move: optimistic, with undo). */
  onMoveLane: (email: EmailListItem, tier: LiveTier) => void;
  /** Toggle a row's selection; `range` extends it from the last toggled row. */
  onPick: (email: EmailListItem, range: boolean) => void;
  /** MAIL_CLEANUP (PR3): a row's clean-up entries; absent with the flags off. */
  entriesFor?: (email: EmailListItem) => readonly MailEntry[];
  onEntry?: (entry: MailEntry, email: EmailListItem) => void;
  /** MAIL_V3 (mail.md §7.1): the row density and the account chips; absent while off. */
  v3?: RowsV3 | null;
  /** PEOPLE_HOME: every row shows its lane tag, not only in mixed lists. */
  everyTag?: boolean;
  /** PEOPLE_HOME with no mail open: rows are table rows with a face and a deadline. */
  table?: { deadlineOf?: PeopleState["deadlineOf"] } | null;
}

export interface RowsV3 {
  density: RowDensity;
  chips: readonly AccountChipInfo[];
  /** W6: the row's right-click / Shift+F10 menu (the action registry); absent = none. */
  contextMenu?: ((email: EmailListItem) => RowMenu) | null;
  /** W6: the row is a drag source for the lane switcher; absent = not draggable. */
  drag?: ((email: EmailListItem) => RowDragProps) | null;
  /** DUE_HORIZON (`user.dueHorizon`): a row with a deadline bucket shows its D-n chip. */
  due?: boolean;
}

interface RowPickProps {
  label: string;
  picked: boolean;
  onPick: (range: boolean) => void;
}

/**
 * The select control. The label is the hit area (the row's full height, 36px
 * wide with a mouse and 44px on touch); the native checkbox inside it carries
 * the state and the name. Shift is read from the click behind the change,
 * which a keyboard toggle (Space) reports as unset.
 */
function RowPick({ label, picked, onPick }: RowPickProps) {
  return (
    // The avatar's column (56px), the row's full height: past 44px either way.
    <label className="flex h-full w-full cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        aria-label={label}
        checked={picked}
        onChange={(event) => onPick((event.nativeEvent as MouseEvent).shiftKey === true)}
        className="focus-ring size-4 cursor-pointer rounded-chip accent-accent-solid pointer-coarse:size-5 [@media(hover:none)]:size-5"
      />
    </label>
  );
}

/** The lane menu on a row: the reader's lane menu, for one row. */
function laneMenuSection(
  email: EmailListItem,
  plan: RowActionPlan,
  t: (key: string) => string,
  onMove: (tier: LiveTier) => void,
): MenuSection {
  const blocked = plan.lanes.blockedReason;
  return {
    id: "lanes",
    // The heading doubles as the reason when lanes cannot be changed.
    heading: blocked ? t(blocked) : t("mailV2.reader.moveTo"),
    items: CORE_TIERS.map((lane) => ({
      id: lane,
      label: lane,
      leading: <span aria-hidden="true" className={`size-2 rounded-full ${LANE_DOT[lane]}`} />,
      kind: "radio" as const,
      checked: email.tier === lane,
      disabled: blocked !== null,
      onSelect: () => {
        if (lane !== email.tier) onMove(lane);
      },
    })),
  };
}

interface RowActionsProps {
  email: EmailListItem;
  plan: RowActionPlan;
  busy: boolean;
  archiveBlocked: string | null;
  onArchive: () => void;
  onSetRead: (isRead: boolean) => void;
  onRemind: (key: ReminderKey) => void;
  onMoveLane: (tier: LiveTier) => void;
  /** Open the menus upward (rows near the end, where below runs off the list). */
  menuSide: "top" | "bottom";
  entries: readonly MailEntry[];
  entriesBlocked: string | null;
  onEntry?: (entry: MailEntry) => void;
}

/** The row's trailing actions: every swipe action is here too (no swipe-only actions). */
function RowActions(props: RowActionsProps) {
  const { email, plan, busy, archiveBlocked, menuSide, entries, entriesBlocked, ...on } = props;
  const { t } = useT();
  const readKey = email.isRead ? "mailV2.row.markUnread" : "mailV2.row.markRead";
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("mailV2.row.archive")}
        title={archiveBlocked ?? t("mailV2.row.archive")}
        disabled={busy || archiveBlocked !== null}
        onClick={on.onArchive}
      >
        <ArchiveIcon />
      </Button>
      <Menu
        label={t("mailV2.list.remind")}
        variant="icon"
        align="end"
        side={menuSide}
        disabled={busy}
        sections={[
          {
            id: "remind",
            heading: t("mailV2.list.remind"),
            items: REMINDER_KEYS.map((key) => ({
              id: key,
              label: t(REMINDER_LABEL_KEYS[key]),
              onSelect: () => on.onRemind(key),
            })),
          },
        ]}
      >
        <ClockIcon />
      </Menu>
      <Menu
        label={t("mailV2.reader.moveTo")}
        variant="icon"
        align="end"
        side={menuSide}
        disabled={busy}
        sections={[laneMenuSection(email, plan, t, on.onMoveLane)]}
      >
        <LanesIcon />
      </Menu>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t(readKey)}
        title={t(readKey)}
        disabled={busy}
        onClick={() => on.onSetRead(!email.isRead)}
      >
        {email.isRead ? <UnreadIcon /> : <ReadIcon />}
      </Button>
      {entries.length > 0 && on.onEntry && (
        <Menu
          label={t("mailClean.rowMenu")}
          variant="icon"
          align="end"
          side={menuSide}
          disabled={busy}
          sections={[
            {
              id: "cleanup",
              // The heading doubles as the reason when the entries cannot run.
              heading: entriesBlocked ?? undefined,
              items: entries.map((entry) => ({
                id: entry.id,
                label: t(entry.labelKey),
                disabled: entriesBlocked !== null,
                onSelect: () => on.onEntry?.(entry),
              })),
            },
          ]}
        >
          <MoreIcon />
        </Menu>
      )}
    </>
  );
}

/**
 * MAIL_V3 hover actions (mail.md §7.1): four — Done · Later · Lane ▾ · ⋯ —
 * each named with its key. The read toggle, the other reminders and the
 * clean-up entries live in ⋯; nothing the v2 overlay offered is lost.
 */
function RowActionsV3(props: RowActionsProps & { laterBlocked: string | null }) {
  const {
    email,
    plan,
    busy,
    archiveBlocked,
    laterBlocked,
    menuSide,
    entries,
    entriesBlocked,
    ...on
  } = props;
  const { t } = useT();
  const readKey = email.isRead ? "mailV2.row.markUnread" : "mailV2.row.markRead";
  // Tooltips name the key from the action registry (mail.md §7.1 "Done (E)").
  const isMac = usePlatform().os === "mac";
  const caps = (keys: string) => hotkeyCaps(keys, isMac);
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("mailV2.reader.done")}
        title={archiveBlocked ?? actionTitle(t("mailV2.reader.done"), actionShortcut("done"), caps)}
        disabled={busy || archiveBlocked !== null}
        onClick={on.onArchive}
      >
        <ArchiveIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("mailV2.reader.later")}
        title={laterBlocked ?? actionTitle(t("mailV2.reader.later"), actionShortcut("later"), caps)}
        disabled={busy || laterBlocked !== null}
        onClick={() => on.onRemind(QUICK_LATER)}
      >
        <ClockIcon />
      </Button>
      <Menu
        label={t("mailV2.reader.moveTo")}
        variant="icon"
        align="end"
        side={menuSide}
        disabled={busy}
        sections={[laneMenuSection(email, plan, t, on.onMoveLane)]}
      >
        <LanesIcon />
      </Menu>
      <Menu
        label={t("mailV3.row.more")}
        variant="icon"
        align="end"
        side={menuSide}
        disabled={busy}
        sections={[
          {
            id: "read",
            items: [{ id: "read", label: t(readKey), onSelect: () => on.onSetRead(!email.isRead) }],
          },
          {
            id: "remind",
            heading: t("mailV2.list.remind"),
            items: REMINDER_KEYS.map((key) => ({
              id: key,
              label: t(REMINDER_LABEL_KEYS[key]),
              disabled: laterBlocked !== null,
              onSelect: () => on.onRemind(key),
            })),
          },
          ...(entries.length > 0 && on.onEntry
            ? [
                {
                  id: "cleanup",
                  heading: entriesBlocked ?? undefined,
                  items: entries.map((entry) => ({
                    id: entry.id,
                    label: t(entry.labelKey),
                    disabled: entriesBlocked !== null,
                    onSelect: () => on.onEntry?.(entry),
                  })),
                },
              ]
            : []),
        ]}
      >
        <MoreIcon />
      </Menu>
    </>
  );
}

/**
 * A touch screen's way to every row action (hover: none, where the overlay
 * never shows): one 44px button, named for the mail, that opens the row's
 * action sheet (row-action-sheet.tsx).
 */
function TouchActions({ subject, onOpen }: { subject: string; onOpen: () => void }) {
  const { t } = useT();
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={t("mailV2.row.moreFor", { subject })}
      aria-haspopup="dialog"
      onClick={onOpen}
      className="size-11"
    >
      <MoreIcon />
    </Button>
  );
}

/** Why the mail is in its lane, worded for the row; null when nothing is recorded. */
function useRowWhy(email: EmailListItem): MailRowWhy | null {
  const { t } = useT();
  const why = pushWhy(email);
  if (!why) return null;
  return why.kind === "quote"
    ? why
    : { kind: "judgment", text: t("notifCenter.judgment", { text: why.text }) };
}

interface MailRowItemProps extends Omit<MailRowsProps, "emails" | "cursorId" | "pickedIds"> {
  email: EmailListItem;
  cursor: boolean;
  picked: boolean;
  selecting: boolean;
  /** One of the last rows: its menus open upward so they stay on screen. */
  nearEnd: boolean;
  /** Open the touch action sheet for this row. */
  onActions: (target: RowActionTarget) => void;
}

function MailRowItem(props: MailRowItemProps) {
  const { email, view, accounts, time, cursor, picked, selecting, everyTag } = props;
  const { t } = useT();
  const { toast } = useToast();
  const why = useRowWhy(email);
  const account = rowAccount(email, accounts);
  const subject = email.subject || t("mailV2.noSubject");
  const plan = rowActionPlan({
    isDemo: props.readOnly,
    needsReconnect: account?.needsReconnect === true,
    tier: email.tier,
  });
  const archiveBlocked = plan.archive.blockedReason ? t(plan.archive.blockedReason) : null;
  const laterBlocked = plan.later.blockedReason ? t(plan.later.blockedReason) : null;
  const laneBlocked = plan.lanes.blockedReason ? t(plan.lanes.blockedReason) : null;
  const menuSide = props.nearEnd ? "top" : "bottom";
  const entries = props.entriesFor?.(email) ?? [];
  const entriesBlockedKey = entriesBlockedReason({
    isDemo: props.readOnly,
    needsReconnect: account?.needsReconnect === true,
  });
  const entriesBlocked = entriesBlockedKey ? t(entriesBlockedKey) : null;
  const href = `/email/${email.id}?markRead=false&queue=${readerQueue(view.filter)}`;
  const leading = props.readOnly ? undefined : (
    <RowPick
      label={t("mailV2.list.select", { subject })}
      picked={picked}
      onPick={(range) => props.onPick(email, range)}
    />
  );
  const touchActions =
    props.readOnly || selecting ? undefined : (
      <TouchActions
        subject={subject}
        onOpen={() =>
          props.onActions({
            email,
            subject,
            blocked: { archive: archiveBlocked, later: laterBlocked, lanes: laneBlocked },
            entries,
            entriesBlocked,
          })
        }
      />
    );
  // MAIL_V3: the compact / default rows; the phone's comfortable row stays MB1's brief row.
  const v3Row = props.v3 && props.v3.density !== "comfortable" ? props.v3.density : null;
  const deadline = props.table?.deadlineOf?.(email, time.locale) ?? null;
  const chip =
    props.v3 && showsAccountChip(props.v3.chips)
      ? chipFor(email.linkedInboxAccountId, props.v3.chips)
      : null;
  const drag = props.readOnly ? null : (props.v3?.drag?.(email) ?? null);
  const menu = props.v3?.contextMenu?.(email) ?? null;
  // DUE_HORIZON: only rows with a deadline bucket (the server sends none while it is off).
  const dueChip = props.v3?.due ? dueChipFor(email.v3, t, time.locale, time.timeZone) : null;
  const due = dueChip ? <DueChipView chip={dueChip} /> : undefined;
  // What a v3 row and a table row are both given.
  const rowProps = {
    sender: senderName(email.from),
    subject,
    snippet: email.snippet,
    why,
    threadCount: email.threadCount,
    time: formatRowTime(email.date, time.now, time.locale, time.timeZone),
    timeIso: email.date,
    // PEOPLE_HOME: every mail carries its tag (founder decision, 2026-12).
    tier: everyTag ? email.tier : rowLane(view, email.tier),
    tierPending: email.tier === null ? t("mailV2.row.sorting") : undefined,
    account: chip,
    unread: !email.isRead,
    hasAttachment: email.attachmentCount > 0,
    selected: cursor,
    href,
    className: !cursor && picked ? PICKED_CLASS : "",
    leading,
    leadingPinned: selecting,
    actions: props.readOnly ? undefined : (
      <RowActionsV3
        email={email}
        plan={plan}
        busy={props.busy}
        archiveBlocked={archiveBlocked}
        laterBlocked={laterBlocked}
        onArchive={() => props.onArchive(email)}
        onSetRead={(isRead) => props.onSetRead(email, isRead)}
        onRemind={(key) => props.onRemind(email, key)}
        onMoveLane={(tier) => props.onMoveLane(email, tier)}
        menuSide={menuSide}
        entries={entries}
        entriesBlocked={entriesBlocked}
        onEntry={props.onEntry && ((entry) => props.onEntry?.(entry, email))}
      />
    ),
    touchActions,
  };
  const row = (
    <SwipeRow
      disabled={selecting || props.busy}
      right={{
        label: t("mailV2.reader.done"),
        icon: <ArchiveIcon />,
        blockedReason: archiveBlocked,
        exits: true,
      }}
      left={{ label: t("mailV2.reader.later"), icon: <ClockIcon />, blockedReason: laterBlocked }}
      onCommit={(direction) => {
        if (direction === "right") props.onArchive(email);
        else props.onRemind(email, QUICK_LATER);
      }}
      onBlocked={(_direction, reason) => toast(reason, "info")}
    >
      {props.table ? (
        <MailTableRow
          {...rowProps}
          person={isPersonMail(email)}
          emailId={email.id}
          deadline={deadline && { text: t(deadline.key, deadline.vars), urgent: deadline.urgent }}
          accounts={props.v3 ? showsAccountChip(props.v3.chips) : false}
        />
      ) : v3Row ? (
        <MailRowV3 {...rowProps} density={v3Row} due={due} />
      ) : (
        <MailRow
          variant="brief"
          emailId={email.id}
          sender={senderName(email.from)}
          subject={subject}
          snippet={email.snippet ?? undefined}
          why={why}
          threadCount={email.threadCount}
          lane={email.tier}
          time={formatRowTime(email.date, time.now, time.locale, time.timeZone)}
          timeIso={email.date}
          tier={rowLane(view, email.tier)}
          compact={props.compact}
          // No AttentionItem yet: the mail is listed, but no lane is claimed.
          tierPending={email.tier === null ? t("mailV2.row.sorting") : undefined}
          source={
            account
              ? { provider: account.provider, nickname: chip?.short ?? account.nickname }
              : null
          }
          due={due}
          unread={!email.isRead}
          hasAttachment={email.attachmentCount > 0}
          selected={cursor}
          href={href}
          className={!cursor && picked ? PICKED_CLASS : ""}
          leading={leading}
          leadingPinned={selecting}
          actions={
            props.readOnly ? undefined : (
              <RowActions
                email={email}
                plan={plan}
                busy={props.busy}
                archiveBlocked={archiveBlocked}
                onArchive={() => props.onArchive(email)}
                onSetRead={(isRead) => props.onSetRead(email, isRead)}
                onRemind={(key) => props.onRemind(email, key)}
                onMoveLane={(tier) => props.onMoveLane(email, tier)}
                menuSide={menuSide}
                entries={entries}
                entriesBlocked={entriesBlocked}
                onEntry={props.onEntry && ((entry) => props.onEntry?.(entry, email))}
              />
            )
          }
          touchActions={touchActions}
        />
      )}
    </SwipeRow>
  );
  return (
    <li {...{ [TRIAGE_ROW_ATTR]: email.id }} {...(drag ?? {})}>
      {picked && <span className="sr-only">{t("mailV2.bulk.rowSelected")}</span>}
      {menu ? (
        <ContextMenu label={menu.label} heading={menu.heading} sections={menu.sections}>
          {row}
        </ContextMenu>
      ) : (
        row
      )}
    </li>
  );
}

export function MailRows(props: MailRowsProps) {
  const { emails, cursorId, pickedIds, ...rest } = props;
  const selecting = pickedIds.size > 0;
  const [sheet, setSheet] = useState<RowActionTarget | null>(null);
  return (
    <>
      <ul className="flex flex-col divide-y divide-line-soft">
        {emails.map((email, index) => (
          <MailRowItem
            key={email.id}
            {...rest}
            email={email}
            cursor={cursorId === email.id}
            picked={pickedIds.has(email.id)}
            selecting={selecting}
            nearEnd={index >= emails.length - MENU_UP_ROWS}
            onActions={setSheet}
          />
        ))}
      </ul>
      <RowActionSheet
        target={sheet}
        busy={props.busy}
        onClose={() => setSheet(null)}
        onArchive={props.onArchive}
        onRemind={props.onRemind}
        onSetRead={props.onSetRead}
        onSelect={(email) => props.onPick(email, false)}
        onMoveLane={props.onMoveLane}
        onEntry={props.onEntry}
      />
    </>
  );
}

export function ThreadRows({
  threads,
  time,
}: {
  threads: readonly EmailThreadRow[];
  time: TimeContext;
}) {
  const { t } = useT();
  return (
    <ul className="flex flex-col divide-y divide-line-soft">
      {threads.map((thread) => {
        const names = thread.participants.map(senderName).join(", ");
        return (
          <li key={thread.threadId}>
            <MailRow
              sender={names}
              threadCount={thread.messageCount}
              subject={thread.subject || t("mailV2.noSubject")}
              snippet={thread.summary ?? thread.lastMessage.snippet ?? undefined}
              time={formatRowTime(
                thread.lastMessage.receivedAt,
                time.now,
                time.locale,
                time.timeZone,
              )}
              timeIso={thread.lastMessage.receivedAt}
              unread={thread.hasUnread}
              href={`/email/${thread.lastMessage.id}?markRead=false`}
            />
          </li>
        );
      })}
    </ul>
  );
}

export function MailListLoading() {
  const { t } = useT();
  return (
    <SkeletonGroup label={t("mailV2.loading")} className="divide-y divide-line-soft">
      {SKELETON_ROWS.map((row) => (
        <MailRowSkeleton key={row} />
      ))}
    </SkeletonGroup>
  );
}

export function MailListError({ onRetry }: { onRetry: () => void }) {
  const { t } = useT();
  return (
    <div role="alert">
      <EmptyState
        headingLevel="h2"
        title={t("mailV2.error.title")}
        description={t("mailV2.error.body")}
        primaryAction={{ label: t("mailV2.retry"), onClick: onRetry }}
      />
    </div>
  );
}

const EMPTY_COPY: Record<LaneView, { title: string; body: string }> = {
  PUSH: { title: "mailV2.empty.push.title", body: "mailV2.empty.push.body" },
  MEETING: { title: "mailV2.empty.meeting.title", body: "mailV2.empty.meeting.body" },
  QUEUE: { title: "mailV2.empty.queue.title", body: "mailV2.empty.queue.body" },
  INFO: { title: "mailV2.empty.info.title", body: "mailV2.empty.info.body" },
  SILENT: { title: "mailV2.empty.silent.title", body: "mailV2.empty.silent.body" },
  ALL: { title: "mailV2.empty.all.title", body: "mailV2.empty.all.body" },
};

/**
 * Nothing in this view. A narrowed view says so and offers the way out; a
 * plain lane gets day-one copy: what will show up here, not that it is missing.
 */
export function MailListEmpty({
  view,
  onClear,
  next,
}: {
  view: ListView;
  onClear: () => void;
  /** MAIL_V3 (MD-1, §7.8): the next lane with mail in it — "Next: MEETING · 1". */
  next?: { label: string; onGo: () => void } | null;
}) {
  const { t } = useT();
  if (isNarrowed(view)) {
    return (
      <EmptyState
        headingLevel="h2"
        icon={<InboxIcon />}
        title={t("mailV2.empty.narrowed.title")}
        description={t("mailV2.empty.narrowed.body")}
        primaryAction={{ label: t("mailV2.clearFilters"), onClick: onClear }}
      />
    );
  }
  const copy = EMPTY_COPY[view.lane];
  return (
    <EmptyState
      headingLevel="h2"
      icon={<InboxIcon />}
      title={t(copy.title)}
      description={t(copy.body)}
      primaryAction={next ? { label: next.label, onClick: next.onGo } : undefined}
    />
  );
}

interface LoadMoreProps {
  shown: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
}

/**
 * Infinite scroll with a real button behind it: the sentinel loads the next
 * page before the end is reached, and the button stays for keyboard users and
 * for a browser that throttles the observer.
 */
export function LoadMore({ shown, total, hasMore, loading, onLoadMore }: LoadMoreProps) {
  const { t } = useT();
  const sentinel = useRef<HTMLDivElement>(null);
  const latest = useRef(onLoadMore);
  useEffect(() => {
    latest.current = onLoadMore;
  });

  useEffect(() => {
    const node = sentinel.current;
    if (!hasMore || loading || !node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { rootMargin: PRELOAD_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading]);

  return (
    <div ref={sentinel} className="flex flex-col items-center gap-1 py-4">
      {hasMore && (
        <Button variant="secondary" size="sm" onClick={onLoadMore} loading={loading}>
          {t(loading ? "mailV2.loadingMore" : "mailV2.loadMore")}
        </Button>
      )}
      <p className="text-role-caption tabular-nums text-ink-muted">
        {t("mailV2.shown", { shown: String(shown), total: String(total) })}
      </p>
    </div>
  );
}
