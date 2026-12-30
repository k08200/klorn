"use client";

/**
 * Mail row v3 (MAIL_V3, mail.md §7.1, founder decision F2): the desktop's
 * one-line Compact row and the 600–1199px two-line Default row. The phone's
 * Comfortable row stays the MB1 brief row (components/ui/mail-row.tsx) — the
 * caller picks by density (mail-v3-model.ts rowDensity).
 *
 *   Compact  ☐/unread dot · Sender (180, 600 if unread) · [Acct] · lane chip
 *            (mixed views only) · Subject — snippet · 📎 · thread n · time
 *   Default  line 1 unread · Sender · [Acct] · lane chip · time
 *            line 2 Subject — why, else the snippet
 *
 * Heights come from the density tokens (h-row-mail-1 = 36px compact, the
 * two-line row is min-h-row-mail); the list sets data-density on its root so
 * the tokens follow the row density even where DENSITY_V3 has not stamped
 * <html>. Under a coarse pointer the tokens give 44px+ (globals.css), and
 * rowDensity never hands a touch screen the compact row.
 *
 * Semantics as MailRow: the body is ONE link (one tab stop, name read in
 * visual order); the checkbox and the hover actions (Done · Later · Lane ▾ ·
 * ⋯) are siblings, revealed on hover / focus-within, never nested. In the
 * compact row "why this lane" is not drawn — it is the link's title (the
 * tooltip) and the reader's Brief says it in full.
 */

import type { LiveTier, Tier } from "@klorn/contract";
import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { LaneChip } from "../ui/lane-chip";
import { AccountChip } from "./account-chip";
import type { AccountChipInfo, BriefWhy } from "./mail-v3-model";

export interface MailRowV3Props {
  density: "compact" | "default";
  sender: string;
  subject: string;
  snippet?: string | null;
  why?: BriefWhy | null;
  time: string;
  timeIso?: string;
  /** Lane chip; only where the view mixes lanes (model.rowLane). */
  tier?: Tier | LiveTier | null;
  /** Neutral "Sorting…" while no lane is recorded. */
  tierPending?: string;
  /** Shown from two connected accounts (showsAccountChip). */
  account?: AccountChipInfo | null;
  /** DUE_HORIZON: the D-n chip (due-chip.tsx), after the lane chip; absent = none. */
  due?: ReactNode;
  unread?: boolean;
  hasAttachment?: boolean;
  threadCount?: number;
  selected?: boolean;
  href: string;
  /** Select checkbox, over the unread dot. */
  leading?: ReactNode;
  leadingPinned?: boolean;
  /** Hover actions: Done · Later · Lane ▾ · ⋯ */
  actions?: ReactNode;
  /** Touch screens (hover: none): one always-visible button. */
  touchActions?: ReactNode;
  className?: string;
}

function Paperclip() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 shrink-0 text-ink-3"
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

export const REVEAL =
  "pointer-events-none opacity-0 transition-opacity duration-120 ease-fluid motion-reduce:transition-none group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100";

export const OVERLAY =
  "pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-control bg-surface-panel p-0.5 opacity-0 shadow-menu ring-1 ring-hairline-control transition-opacity duration-120 ease-fluid motion-reduce:transition-none group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:hidden";

/** 📎 and the number of mails in the conversation. */
export function RowMarks(props: Pick<MailRowV3Props, "hasAttachment" | "threadCount">) {
  const { t } = useT();
  const threads = (props.threadCount ?? 0) > 1 ? props.threadCount : null;
  return (
    <>
      {props.hasAttachment && (
        <>
          <Paperclip />
          <span className="sr-only">{t("mailRow.hasAttachment")}</span>
        </>
      )}
      {threads && (
        <span className="shrink-0 rounded-chip bg-hover px-1.5 text-role-caption font-semibold tabular-nums text-ink-2">
          <span aria-hidden="true">{threads}</span>
          <span className="sr-only">{t("mailRow.threadCount", { count: String(threads) })}</span>
        </span>
      )}
    </>
  );
}

export function MailRowV3(props: MailRowV3Props) {
  const { t } = useT();
  const { density, selected = false, unread = false } = props;
  const compact = density === "compact";
  // The time gives way to the hover actions instead of showing half covered.
  const timeYields = props.actions
    ? "transition-opacity duration-120 group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:opacity-100"
    : "";
  const dotYields = !props.leading
    ? ""
    : props.leadingPinned
      ? "opacity-0"
      : "group-focus-within:opacity-0 group-hover:opacity-0";

  const sender = (
    <span
      className={`min-w-0 truncate text-role-label ${compact ? "w-[180px] shrink-0" : ""} ${unread ? "font-semibold text-ink" : "text-ink-2"}`}
    >
      {props.sender}
    </span>
  );
  const badges = (
    <>
      {props.account && <AccountChip account={props.account} />}
      {props.tier && <LaneChip tier={props.tier} />}
      {!props.tier && props.tierPending && (
        <span className="shrink-0 rounded-full border border-dashed border-hairline-control px-2 text-role-caption text-ink-3">
          {props.tierPending}
        </span>
      )}
      {props.due}
    </>
  );
  const trailing = (
    <>
      <RowMarks hasAttachment={props.hasAttachment} threadCount={props.threadCount} />
      <time
        dateTime={props.timeIso}
        className={`ml-auto shrink-0 pl-2 text-role-meta tabular-nums text-ink-3 ${timeYields}`}
      >
        {props.time}
      </time>
    </>
  );
  const secondary = props.why?.text || props.snippet || null;

  const body = compact ? (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {sender}
      {badges}
      <span className="min-w-0 flex-1 truncate text-role-body">
        <span className={unread ? "font-medium text-ink" : "text-ink-2"}>{props.subject}</span>
        {props.snippet && <span className="text-role-meta text-ink-3"> — {props.snippet}</span>}
      </span>
      {trailing}
    </span>
  ) : (
    <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        {sender}
        {badges}
        {trailing}
      </span>
      <span className="min-w-0 truncate text-role-body">
        <span className={unread ? "font-medium text-ink" : "text-ink-2"}>{props.subject}</span>
        {secondary && (
          <span
            data-testid="row-why"
            className={`text-role-meta ${props.why?.kind === "quote" ? "text-ink-2" : "text-ink-3"}`}
          >
            {" "}
            — {secondary}
          </span>
        )}
      </span>
    </span>
  );

  return (
    <div
      data-testid="mail-row"
      data-row-density={density}
      className={`group relative flex items-stretch hover:z-10 focus-within:z-20 has-[[aria-expanded=true]]:z-30 transition-colors duration-120 ease-fluid motion-reduce:transition-none ${
        selected
          ? "bg-selected"
          : "hover:bg-hover focus-within:bg-hover [@media(hover:none)]:hover:bg-transparent"
      } ${props.className ?? ""}`}
    >
      {selected && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[3px] bg-accent-solid forced-colors:bg-[Highlight]"
        />
      )}
      <Link
        href={props.href}
        aria-current={selected ? "true" : undefined}
        title={compact && props.why ? props.why.text : undefined}
        className={`focus-ring flex w-full min-w-0 items-center gap-2 pr-3 pl-9 text-left focus-visible:-outline-offset-2 pointer-coarse:pl-11 ${
          compact ? "h-row-mail-1" : "min-h-row-mail py-1.5"
        } ${props.touchActions ? "[@media(hover:none)]:pr-14" : ""}`}
      >
        <span
          aria-hidden="true"
          className={`absolute left-4 top-1/2 size-1.5 -translate-y-1/2 rounded-full ${unread ? "bg-accent-solid forced-colors:bg-[CanvasText]" : "bg-transparent"} ${dotYields}`}
        />
        {unread && <span className="sr-only">{t("mailRow.unread")}</span>}
        {body}
      </Link>
      {props.leading && (
        <div
          className={`absolute inset-y-0 left-0 flex w-9 pointer-coarse:w-11 ${props.leadingPinned ? "" : REVEAL}`}
        >
          {props.leading}
        </div>
      )}
      {props.actions && <div className={OVERLAY}>{props.actions}</div>}
      {props.touchActions && (
        <div className="absolute right-1 top-1/2 hidden -translate-y-1/2 [@media(hover:none)]:block">
          {props.touchActions}
        </div>
      )}
    </div>
  );
}

export default MailRowV3;
