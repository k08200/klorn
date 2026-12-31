/**
 * MailRow — the thread-aware three-line row (design detail pass, signature
 * detail 4; Row.dc / TodayScreen.dc canvas), shared by Today and Mail. Pure
 * presentation: props in, callbacks out.
 *
 *   line 1  unread dot · sender 13/500 dim · thread count chip · SourceBadge ·
 *           LaneChip (only where the list is not already one lane) · time
 *   line 2  subject 17/600 (15/600 in the compact split-view list)
 *   line 3  why it is in its lane, 12/500 in the lane's chip ink — or, when no
 *           reason was recorded, the snippet in muted text on its own line
 *
 * An optional lane rail runs down the left edge: 2px for PUSH and MEETING,
 * 1px at 50% for QUEUE, INFO and SILENT, so the loud lanes read first.
 *
 * Semantics: the row body is ONE interactive element (a link with `href`, a
 * button with `onOpen`), so it gets a single tab stop and an accessible name
 * read in visual order. Trailing actions are siblings, never nested inside it,
 * and float as an overlay pill 12px from the right edge: they never reflow the
 * row (W6). They show on hover or keyboard focus and are not rendered visibly
 * under (hover: none); on touch, swipe and the reader carry the same actions.
 * An optional `leading` control (Mail's select checkbox) is a sibling too: it
 * sits over the unread dot, appears on hover / focus, and stays while
 * `leadingPinned`; the dot yields to it.
 *
 * The `brief` variant is Mail's list row (mobile redesign PR3, MB1 "Editorial
 * Brief", LOCKED 2026-11-14): a 34px monogram, the sender 14.5/600 with the
 * paper clip and the time 12.5 on the right; the lane chip and the subject 14.5
 * on one line; then deadline, thread size, account and why. The chips stand below the sender,
 * because on a narrow phone they left its name no room. Why is a verified
 * quote in curly quotes, else "Klorn's call · …" in muted ink, else the
 * snippet (`why`, already worded by the caller; plain text only). The leading
 * control takes the avatar's place. On a touch screen (hover: none), where
 * the hover overlay never shows, `touchActions` stays visible instead: one
 * 44px button that opens the row's actions.
 */

import type { LiveTier, Tier } from "@klorn/contract";
import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { toLiveTier } from "../../lib/tiers";
import { LANE_INK_CLASS, LaneChip } from "./lane-chip";
import { MonogramAvatar } from "./monogram-avatar";
import { SourceBadge, type SourceProvider } from "./source-badge";

export interface MailRowSource {
  provider: SourceProvider | (string & {});
  nickname?: string | null;
}

export interface MailRowProps {
  sender: string;
  /** For the sender's photo on the brief row's avatar. */
  emailId?: string;
  subject: string;
  /** First line of the body; shown on line 3 only when there is no reason. */
  snippet?: string;
  /** Why the mail is in its lane (resolved tierReason), line 3 in lane ink. */
  reason?: string | null;
  /** Messages in this thread inside the list; a chip shows from 2. */
  threadCount?: number;
  /** The row's recorded lane: colours the reason and the rail. */
  lane?: Tier | null;
  /** Draw the lane rail on the left edge (Today's lane cards). */
  rail?: boolean;
  /** The split-view list: 14px subject instead of 15px. */
  compact?: boolean;
  /** Display time, already formatted by the caller ("09:41", "Mon"). */
  time: string;
  /** Machine-readable time for <time dateTime>. */
  timeIso?: string;
  /** Recorded lane. Omit/null for no chip — never a guess. */
  tier?: Tier | null;
  /**
   * Shown in the chip's place while there is no recorded lane ("Sorting…").
   * A neutral, dashed capsule: it says the judge has not assigned a lane, and
   * never borrows a lane's colour. Ignored when `tier` is set.
   */
  tierPending?: string;
  source?: MailRowSource | null;
  unread?: boolean;
  hasAttachment?: boolean;
  selected?: boolean;
  /** Navigate on activation (renders a link)… */
  href?: string;
  /** …or handle activation (renders a button). */
  onOpen?: () => void;
  /** Trailing actions, shown on hover / focus-within. Use ui/button. */
  actions?: ReactNode;
  /** A control over the unread dot (a select checkbox), shown on hover / focus-within. */
  leading?: ReactNode;
  /** Keep `leading` visible regardless of hover (a selection is in progress). */
  leadingPinned?: boolean;
  /** Mail's MB1 list row: avatar, sender and time, subject, why. */
  variant?: "default" | "brief";
  /** brief: why the mail is in its lane, already worded; replaces `reason`. */
  why?: MailRowWhy | null;
  /** brief: always-visible actions on a touch screen (hover: none). */
  touchActions?: ReactNode;
  /** DUE_HORIZON: the D-n chip (components/mail/due-chip.tsx), after the lane chip. */
  due?: ReactNode;
  className?: string;
}

export interface MailRowWhy {
  /** "quote": verified evidence, ink; "judgment": the judge's own text, muted. */
  kind: "quote" | "judgment";
  text: string;
}

const BODY_CLASS =
  "focus-ring flex w-full min-w-0 flex-col gap-[3px] py-3 pr-[18px] text-left focus-visible:-outline-offset-2";

/** 2px for the lanes that interrupt, 1px at half strength for the rest. */
const RAIL_CLASS: Record<LiveTier, string> = {
  PUSH: "w-0.5 bg-tier-push-ink",
  MEETING: "w-0.5 bg-tier-meeting-ink",
  QUEUE: "w-px bg-tier-queue-ink/50",
  INFO: "w-px bg-tier-info-ink/50",
  SILENT: "w-px bg-tier-silent-ink/50",
};

function PaperclipGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 shrink-0 text-ink-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13.5 7.5 8.2 12.8a3.2 3.2 0 0 1-4.5-4.5l5.6-5.6a2.1 2.1 0 0 1 3 3L6.7 11.3a1.1 1.1 0 0 1-1.5-1.5l5-5" />
    </svg>
  );
}

function ThreadCount({ count }: { count: number }) {
  const { t } = useT();
  return (
    <span className="shrink-0 rounded-chip bg-surface-hover px-1.5 text-role-caption font-semibold tabular-nums text-ink-soft">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{t("mailRow.threadCount", { count: String(count) })}</span>
    </span>
  );
}

function MetaLine(props: MailRowProps) {
  const { t } = useT();
  const { sender, time, timeIso, tier, source, unread, hasAttachment, tierPending } = props;
  // The dot gives way to the leading control wherever that control is showing.
  const dotYields = !props.leading
    ? ""
    : props.leadingPinned
      ? "opacity-0"
      : "group-focus-within:opacity-0 group-hover:opacity-0";
  // The hover/focus action overlay sits on the right edge, over the time; the
  // time steps aside instead of showing half-covered behind it. Touch screens
  // never show the overlay, so the time stays there.
  const timeYields = props.actions
    ? "transition-opacity duration-120 ease-fluid group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:opacity-100"
    : "";
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className={`-ml-2.5 size-1.5 shrink-0 rounded-full ${unread ? "bg-accent-solid" : "bg-transparent"} ${dotYields}`}
      />
      {unread && <span className="sr-only">{t("mailRow.unread")}</span>}
      <span className="min-w-0 truncate text-role-label text-ink-mid">{sender}</span>
      {(props.threadCount ?? 0) > 1 && <ThreadCount count={props.threadCount ?? 0} />}
      {source && <SourceBadge provider={source.provider} nickname={source.nickname} />}
      {tier && <LaneChip tier={tier} />}
      {!tier && tierPending && (
        <span className="shrink-0 rounded-full border border-dashed border-line-strong px-2 py-px text-role-caption text-ink-muted">
          {tierPending}
        </span>
      )}
      {props.due}
      {hasAttachment && (
        <>
          <PaperclipGlyph />
          <span className="sr-only">{t("mailRow.hasAttachment")}</span>
        </>
      )}
      <span className="flex-1" />
      <time
        dateTime={timeIso}
        className={`shrink-0 text-role-caption tabular-nums text-ink-muted ${timeYields}`}
      >
        {time}
      </time>
    </span>
  );
}

function RowContent(props: MailRowProps) {
  const { subject, snippet, reason, compact } = props;
  const lane = props.lane ? toLiveTier(props.lane) : null;
  return (
    <>
      <MetaLine {...props} />
      <span
        className={`min-w-0 truncate text-ink ${compact ? "text-role-body font-semibold" : "text-role-head tracking-[-0.005em]"}`}
      >
        {subject}
      </span>
      {reason ? (
        <span
          className={`min-w-0 truncate text-role-caption font-medium ${lane ? LANE_INK_CLASS[lane] : "text-ink-mid"}`}
        >
          {reason}
        </span>
      ) : snippet ? (
        <span className="min-w-0 truncate text-role-caption text-ink-muted">{snippet}</span>
      ) : null}
    </>
  );
}

/** Line 1 of the brief row: unread, the sender in full width, the paper clip, time. */
function BriefMeta(props: MailRowProps) {
  const { t } = useT();
  const { sender, time, timeIso, unread, hasAttachment } = props;
  const timeYields = props.actions
    ? "transition-opacity duration-120 ease-fluid group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:opacity-100"
    : "";
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {unread && <span className="sr-only">{t("mailRow.unread")}</span>}
      <span
        data-testid="row-sender"
        className={`min-w-0 truncate text-[0.90625rem] leading-5 font-semibold ${unread ? "text-ink" : "text-ink-mid"}`}
      >
        {sender}
      </span>
      {hasAttachment && (
        <>
          <PaperclipGlyph />
          <span className="sr-only">{t("mailRow.hasAttachment")}</span>
        </>
      )}
      <span className="flex-1" />
      <time
        dateTime={timeIso}
        className={`shrink-0 text-[0.78125rem] leading-4 tabular-nums text-ink-muted ${timeYields}`}
      >
        {time}
      </time>
    </span>
  );
}

/** Line 2: the lane before the subject, and nothing else: the subject needs its room. */
function BriefSubject(props: MailRowProps) {
  const { subject, tier, tierPending } = props;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {tier && <LaneChip tier={tier} />}
      {!tier && tierPending && (
        <span className="shrink-0 rounded-full border border-dashed border-line-strong px-2 py-px text-role-caption text-ink-muted">
          {tierPending}
        </span>
      )}
      <span
        data-testid="row-subject"
        className={`min-w-0 truncate text-[0.90625rem] leading-5 ${props.unread ? "font-medium text-ink" : "text-ink-soft"}`}
      >
        {subject}
      </span>
    </span>
  );
}

/** Line 3: deadline, thread size and account, then why it is in its lane or its first words. */
function BriefContent(props: MailRowProps) {
  const { snippet, why, source, due } = props;
  const threads = (props.threadCount ?? 0) > 1 ? props.threadCount : undefined;
  return (
    <>
      <BriefMeta {...props} />
      <BriefSubject {...props} />
      {(due || threads || source || why || snippet) && (
        <span className="flex min-w-0 items-center gap-1.5">
          {due}
          {threads && <ThreadCount count={threads} />}
          {source && <SourceBadge provider={source.provider} nickname={source.nickname} />}
          {why ? (
            <span
              data-testid="row-why"
              className={`min-w-0 truncate text-[0.78125rem] leading-4 ${why.kind === "quote" ? "text-ink-soft" : "text-ink-muted"}`}
            >
              {why.text}
            </span>
          ) : snippet ? (
            <span className="min-w-0 truncate text-[0.78125rem] leading-4 text-ink-muted">
              {snippet}
            </span>
          ) : null}
        </span>
      )}
    </>
  );
}

/** Shown on hover / focus; also while pinned. On a touch screen, only while pinned. */
function revealClass(pinned: boolean | undefined): string {
  return pinned
    ? ""
    : "pointer-events-none opacity-0 transition-opacity duration-120 ease-fluid group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100";
}

/** Mail's MB1 row: the avatar column, the three lines, a 44px touch action. */
function BriefMailRow(props: MailRowProps) {
  const { href, onOpen, selected = false, actions, leading, touchActions, className = "" } = props;
  const current = selected ? ("true" as const) : undefined;
  const avatarYields = !leading
    ? ""
    : props.leadingPinned
      ? "opacity-0"
      : "group-focus-within:opacity-0 group-hover:opacity-0";
  const bodyClass = `focus-ring flex min-h-14 w-full min-w-0 items-start gap-3 py-2.5 pl-4 text-left focus-visible:-outline-offset-2 ${touchActions ? "pr-4 [@media(hover:none)]:pr-14" : "pr-4"}`;
  const content = (
    <>
      <span className="relative mt-0.5 shrink-0">
        <MonogramAvatar
          name={props.sender}
          emailId={props.emailId}
          size={34}
          testId="row-avatar"
          className={`transition-opacity duration-120 ease-fluid ${avatarYields}`}
        />
        {props.unread && (
          <span
            aria-hidden="true"
            className="absolute -left-2.5 top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-accent-solid"
          />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <BriefContent {...props} />
      </span>
    </>
  );
  return (
    <div
      data-testid="mail-row"
      className={`group relative transition-colors duration-120 ease-fluid ${
        selected
          ? "bg-accent-solid/6"
          : "hover:bg-surface-raised focus-within:bg-surface-raised [@media(hover:none)]:hover:bg-transparent"
      } ${className}`}
    >
      {selected && (
        <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px] bg-accent-solid" />
      )}
      {href ? (
        <Link href={href} aria-current={current} className={bodyClass}>
          {content}
        </Link>
      ) : (
        <button type="button" onClick={onOpen} aria-current={current} className={bodyClass}>
          {content}
        </button>
      )}
      {leading && (
        // Over the avatar: 16px gutter + 34px avatar + its gap, the row's full height.
        <div className={`absolute inset-y-0 left-0 flex w-14 ${revealClass(props.leadingPinned)}`}>
          {leading}
        </div>
      )}
      {actions && <div className={OVERLAY_CLASS}>{actions}</div>}
      {touchActions && (
        <div className="absolute right-1 top-1/2 hidden -translate-y-1/2 [@media(hover:none)]:block">
          {touchActions}
        </div>
      )}
    </div>
  );
}

const OVERLAY_CLASS =
  "pointer-events-none absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-control bg-surface-panel p-1 opacity-0 shadow-menu ring-1 ring-line-strong transition-opacity duration-120 ease-fluid group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:hidden";

export function MailRow(props: MailRowProps) {
  if (props.variant === "brief") return <BriefMailRow {...props} />;
  const { href, onOpen, selected = false, actions, leading, className = "" } = props;
  const lane = props.lane ? toLiveTier(props.lane) : null;
  const current = selected ? ("true" as const) : undefined;
  // A leading checkbox gets its own gutter so it never sits on the sender.
  const bodyClass = `${BODY_CLASS} ${leading ? "pl-9 pointer-coarse:pl-11" : "pl-4"}`;
  return (
    <div
      className={`group relative transition-colors duration-120 ease-fluid ${
        selected ? "bg-accent-solid/6" : "hover:bg-surface-raised focus-within:bg-surface-raised"
      } ${className}`}
    >
      {selected ? (
        <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px] bg-accent-solid" />
      ) : (
        props.rail &&
        lane && (
          <span aria-hidden="true" className={`absolute inset-y-0 left-0 ${RAIL_CLASS[lane]}`} />
        )
      )}
      {href ? (
        <Link href={href} aria-current={current} className={bodyClass}>
          <RowContent {...props} />
        </Link>
      ) : (
        <button type="button" onClick={onOpen} aria-current={current} className={bodyClass}>
          <RowContent {...props} />
        </button>
      )}
      {leading && (
        <div
          // Centred on the first line (12px padding + its 18px line height).
          className={`absolute left-0 top-0 flex h-[42px] items-center ${
            props.leadingPinned
              ? ""
              : "pointer-events-none opacity-0 transition-opacity duration-120 ease-fluid group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
          }`}
        >
          {leading}
        </div>
      )}
      {actions && <div className={OVERLAY_CLASS}>{actions}</div>}
    </div>
  );
}

export default MailRow;
