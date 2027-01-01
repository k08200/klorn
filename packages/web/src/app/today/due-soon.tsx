"use client";

/**
 * Today's "Due soon" group (DUE_DIGEST, deadline plan decision 4): what the
 * user owes that is due within 24 hours or is overdue, each with its D-n chip,
 * at the top of Today. The same list is the one phone alert a day. Each row
 * opens its mail (in the account it arrived in) and offers "Already handled"
 * for work done outside mail; that closes the row, and Undo puts it back.
 *
 * Shown only while the server opens the feature to the user (`/me`
 * user.dueDigest), and only when something is due: an empty group says
 * nothing. Chips come from the server (`dueBucket` / `dueDays`, read in the
 * user's zone by the same function as the mail rows' D-n chip).
 */

import type { DueSoonItem } from "@klorn/contract";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import Button from "../../components/ui/button";
import { useAuth } from "../../lib/auth";
import type { ConnectedAccount } from "../../lib/connected-accounts";
import { useT } from "../../lib/i18n";
import { rowAccount } from "../email/_v2/model";
import { BlockError, TodayBlock } from "./block";
import { dueChip, dueOriginLine } from "./due-soon-model";
import { useDueSoon, useMarkDueSoonHandled, useUndoDueSoonHandled } from "./use-due-soon";

const CHIP_TONE = {
  danger: "bg-state-danger-bg text-state-danger-ink",
  warn: "bg-state-warn-bg text-state-warn-ink",
} as const;

interface Notice {
  kind: "handled" | "undone" | "handledError" | "undoError";
  title: string;
  receiptId?: string;
}

interface DueSoonGroupProps {
  accounts: readonly ConnectedAccount[];
  /** `card`: one card (the desktop column); `lane` (default): header on the canvas. */
  layout?: "lane" | "card";
}

export function DueSoonGroup({ accounts, layout }: DueSoonGroupProps) {
  const { user } = useAuth();
  // With the checklist its rows are items there: the same promise is not shown twice.
  const enabled = user?.dueDigest === true && user.checklist !== true;
  const { t } = useT();
  const query = useDueSoon(enabled);
  const handled = useMarkDueSoonHandled();
  const undo = useUndoDueSoonHandled();
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The row the user acted on leaves the list: keep focus on what happened to it.
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  if (!enabled) return null;
  const items = query.data?.items ?? [];
  if (!query.isError && items.length === 0 && !notice) return null;

  const markHandled = async (item: DueSoonItem) => {
    try {
      const result = await handled.mutateAsync(item);
      setNotice({ kind: "handled", title: item.title, receiptId: result.receiptId });
    } catch {
      setNotice({ kind: "handledError", title: item.title });
    }
  };
  const undoHandled = async (current: Notice) => {
    if (!current.receiptId) return;
    try {
      await undo.mutateAsync(current.receiptId);
      setNotice({ kind: "undone", title: current.title });
    } catch {
      setNotice({ kind: "undoError", title: current.title });
    }
  };

  return (
    <div id="due-soon" className="scroll-mt-4">
      <TodayBlock
        headingId="today-due-soon"
        title={t("today.dueSoon.title")}
        hint={t("today.dueSoon.hint")}
        layout={layout}
      >
        {query.isError ? (
          <BlockError
            inset
            message={t("today.dueSoon.error")}
            onRetry={() => void query.refetch()}
          />
        ) : null}
        {notice ? (
          <div
            ref={noticeRef}
            tabIndex={-1}
            role={notice.kind.endsWith("Error") ? "alert" : "status"}
            data-testid="due-soon-notice"
            className="focus-ring flex flex-wrap items-center gap-2 px-[18px] py-2 text-role-caption text-ink"
          >
            <span
              className={`min-w-0 flex-1 break-words ${
                notice.kind.endsWith("Error") ? "text-state-danger-ink" : ""
              }`}
            >
              {t(`today.dueSoon.notice.${notice.kind}`, { title: notice.title })}
            </span>
            {notice.kind === "handled" && notice.receiptId ? (
              <Button
                variant="secondary"
                size="sm"
                loading={undo.isPending}
                onClick={() => void undoHandled(notice)}
              >
                {t("today.dueSoon.undo")}
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              {t("today.dueSoon.dismiss")}
            </Button>
          </div>
        ) : null}
        {items.length > 0 ? (
          <ul className="divide-y divide-hairline">
            {items.map((item) => (
              <DueSoonRow
                key={item.id}
                item={item}
                accounts={accounts}
                busy={handled.isPending && handled.variables?.id === item.id}
                onHandled={() => void markHandled(item)}
              />
            ))}
          </ul>
        ) : null}
      </TodayBlock>
    </div>
  );
}

function DueSoonRow({
  item,
  accounts,
  busy,
  onHandled,
}: {
  item: DueSoonItem;
  accounts: readonly ConnectedAccount[];
  busy: boolean;
  onHandled: () => void;
}) {
  const { t, locale } = useT();
  const chip = dueChip(item, t);
  const origin = dueOriginLine(item, t);
  const mailbox =
    item.emailId !== null
      ? rowAccount({ linkedInboxAccountId: item.linkedInboxAccountId }, accounts)?.email || null
      : null;
  const due = new Date(item.dueAt);
  const dueLabel = Number.isNaN(due.getTime())
    ? item.dueAt
    : new Intl.DateTimeFormat(locale, {
        month: "short",
        day: "numeric",
        ...(item.dueTimeKnown !== false && { hour: "numeric", minute: "2-digit" }),
      }).format(due);
  const titleId = `due-soon-${item.id}`;
  const body = (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <span
          data-testid="due-soon-chip"
          className={`rounded-chip px-2 py-0.5 text-role-caption font-semibold ${CHIP_TONE[chip.tone]}`}
        >
          {chip.label}
        </span>
        <span id={titleId} className="min-w-0 break-words text-role-label font-semibold text-ink">
          {item.title}
        </span>
      </p>
      <p className="mt-1 break-words text-role-caption text-ink-2">
        <time dateTime={item.dueAt}>{dueLabel}</time>
        {item.dueText ? <> · {item.dueText}</> : null}
        {origin ? <> · {origin}</> : null}
      </p>
      {mailbox ? (
        <p className="mt-1 break-words text-role-caption text-ink-2">
          {t("mailV2.reader.account", { account: mailbox })}
        </p>
      ) : null}
      {item.completionSuggested ? (
        <p className="mt-1 break-words text-role-caption text-state-ok-ink">
          {t("today.dueSoon.suggested")}
        </p>
      ) : null}
    </>
  );
  return (
    <li className="flex flex-col gap-2 px-[18px] py-3 sm:flex-row sm:items-start">
      {item.emailId ? (
        <Link
          className="focus-ring -mx-1 block min-w-0 flex-1 rounded-control px-1 hover:bg-hover"
          href={`/email/${encodeURIComponent(item.emailId)}?markRead=false&queue=all`}
        >
          {body}
        </Link>
      ) : (
        <div className="min-w-0 flex-1">{body}</div>
      )}
      <Button
        variant="secondary"
        size="sm"
        className="shrink-0 self-start"
        loading={busy}
        aria-describedby={titleId}
        onClick={onHandled}
      >
        {t("today.dueSoon.handled")}
      </Button>
    </li>
  );
}
