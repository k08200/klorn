"use client";

/**
 * A row of the mail table (PEOPLE_HOME, founder design v10, picture 3): face,
 * name, lane, subject and first words, deadline, account, time. Styles:
 * `.ph-mail-row*` in app/people-home.css.
 *
 * Semantics as MailRowV3: the body is ONE link, read in visual order; the
 * checkbox (over the face) and the hover actions are siblings, never nested.
 */

import Link from "next/link";
import { useT } from "../../lib/i18n";
import { Face } from "../people-home/face";
import { LaneChip } from "../ui/lane-chip";
import { type MailRowV3Props, OVERLAY, REVEAL, RowMarks } from "./mail-row-v3";

export interface MailTableRowProps extends Omit<MailRowV3Props, "density" | "due"> {
  /** A person wrote it; lists and machines get no face. */
  person: boolean;
  deadline: { text: string; urgent: boolean } | null;
  /** Two accounts or more: the account has its own column. */
  accounts: boolean;
}

export function MailTableRow(props: MailTableRowProps) {
  const { t } = useT();
  const { selected = false, unread = false, account } = props;
  const pinned = props.leadingPinned === true;
  return (
    <div
      data-testid="mail-row"
      data-row-density="table"
      data-unread={unread || undefined}
      className={`ph-mail-row group ${selected ? "bg-selected" : ""} ${props.className ?? ""}`}
    >
      <Link
        href={props.href}
        aria-current={selected ? "true" : undefined}
        title={props.why?.text}
        className={`ph-mail-row-link focus-ring ${props.touchActions ? "[@media(hover:none)]:pr-14" : ""}`}
      >
        {unread && (
          <>
            <span aria-hidden="true" className="ph-mail-row-dot" />
            <span className="sr-only">{t("mailRow.unread")}</span>
          </>
        )}
        <span className="ph-mail-row-cells" data-accounts={props.accounts || undefined}>
          <span
            className={
              props.leading
                ? `ph-mail-row-face transition-opacity duration-120 motion-reduce:transition-none ${
                    pinned ? "opacity-0" : "group-focus-within:opacity-0 group-hover:opacity-0"
                  }`
                : "ph-mail-row-face"
            }
          >
            {props.person && <Face name={props.sender} size="row" />}
          </span>
          <span className="ph-mail-row-name">{props.sender}</span>
          <span className="ph-mail-row-lane flex">
            {props.tier ? (
              <LaneChip tier={props.tier} />
            ) : (
              props.tierPending && (
                <span className="shrink-0 rounded-full border border-dashed border-hairline-control px-2 text-role-caption text-ink-3">
                  {props.tierPending}
                </span>
              )
            )}
          </span>
          <span className="ph-mail-row-subject">
            <span className="min-w-0 truncate">
              <span className="ph-mail-row-title">{props.subject}</span>
              {props.snippet && <span className="ph-mail-row-snippet"> {props.snippet}</span>}
            </span>
            <RowMarks hasAttachment={props.hasAttachment} threadCount={props.threadCount} />
          </span>
          <span className="ph-mail-row-due">
            {props.deadline && (
              <span className={props.deadline.urgent ? "ph-red" : ""}>{props.deadline.text}</span>
            )}
          </span>
          {props.accounts && (
            <span className="ph-mail-row-account" title={account?.email ?? undefined}>
              {account?.name}
              {account?.needsReconnect && (
                <span className="text-state-warn-ink">
                  <span aria-hidden="true"> ⚠</span>
                  <span className="sr-only">{t("mailV2.accounts.needsReconnect")}</span>
                </span>
              )}
            </span>
          )}
          <time
            dateTime={props.timeIso}
            className={`ph-mail-row-time ${props.actions ? "group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:opacity-100!" : ""}`}
          >
            {props.time}
          </time>
        </span>
      </Link>
      {props.leading && (
        <div className={`ph-mail-row-pick ${pinned ? "" : REVEAL}`}>{props.leading}</div>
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
