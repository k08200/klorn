"use client";

/**
 * Needs you (shell-ia.md §4.1–§4.4; SHELL_V3) — the top of Today: one ranked
 * list of everything that waits on the user, from `GET /api/today/needs-you`.
 * Reply deadlines, PUSH and MEETING mail, approvals and accounts that need a
 * reconnect share it; QUEUE never does. Each row says what it is, why it
 * needs the user, which account it belongs to (when there is more than one),
 * and offers ONE primary action. Approvals open a review sheet on Today
 * (needs-you-review.tsx) — they are never approved from the row.
 *
 * States (§4.4): loading, its own failure with a retry, "Sorting your mail"
 * while the first sync runs and nothing is sorted yet, "Nothing needs you
 * right now" with what comes next (no celebration — measured facts only), and
 * a note when a source could not be read (the list is then a lower bound).
 */

import type { NeedsYouItem, NeedsYouResponse } from "@klorn/contract";
import Link from "next/link";
import { useCallback, useId, useState } from "react";
import Button from "../../components/ui/button";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { BlockError, CARD_CLASS, MailRowsSkeleton } from "./block";
import { laneThreads, type TimeContext } from "./mail-column";
import { MAIL_HREF, preselectMailLane } from "./mail-link";
import {
  actionLabelKey,
  approvalIds,
  kindLabelKey,
  NEEDS_YOU_VISIBLE_ROWS,
  type NeedsYouState,
  needsYouState,
  railClass,
  rowAccountLabel,
  rowIntent,
  visibleRows,
} from "./needs-you-model";
import { NeedsYouReview } from "./needs-you-review";
import { NextEvents } from "./next-events";
import { useLaneCounts, useTodayEvents } from "./use-today-data";

const HEADING_ID = "today-needs-you";

/** A link styled as the secondary button: the row's one action, 44px on touch. */
const ACTION_LINK_CLASS =
  "focus-ring inline-flex min-h-9 shrink-0 items-center justify-center rounded-control border border-hairline-control bg-surface-panel px-3 text-role-label text-ink transition-colors duration-120 ease-fluid hover:bg-hover pointer-coarse:min-h-11";

interface NeedsYouProps {
  needsYou: {
    data: NeedsYouResponse | null;
    loading: boolean;
    failed: boolean;
    retry: () => void;
  };
  /** How many accounts are connected: labels show only when there are several. */
  accountCount: number;
  /** The first sync is running: mail is still being sorted. */
  firstSync: boolean;
  time: TimeContext;
  className?: string;
}

export function NeedsYou({
  needsYou,
  accountCount,
  firstSync,
  time,
  className = "",
}: NeedsYouProps) {
  const { t } = useT();
  const { initSync } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [approved, setApproved] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<string | null>(null);
  const listId = useId();

  const items = (needsYou.data?.items ?? []).filter(
    (item) => item.kind !== "approval" || (item.sourceId !== held && !approved.has(item.sourceId)),
  );
  const data = needsYou.data ? { ...needsYou.data, items } : null;
  const state = needsYouState({
    loading: needsYou.loading,
    failed: needsYou.failed,
    syncing: firstSync,
    data,
  });
  const { shown, more } = visibleRows(items, expanded);
  // Raw list, not the filtered one: a rejection held behind Undo keeps the sheet mounted.
  const hasApprovals = approvalIds(needsYou.data?.items ?? []).length > 0;

  const onApproved = useCallback((id: string) => setApproved((prev) => new Set([...prev, id])), []);

  return (
    <section aria-labelledby={HEADING_ID} className={`flex min-w-0 flex-col gap-2 ${className}`}>
      <h2 id={HEADING_ID} className="text-role-head text-ink">
        {t("today.needsYou.title")}
      </h2>
      {firstSync && state === "list" && <SortingLine emails={initSync.emails} />}
      <StateBody state={state} needsYou={needsYou} time={time} emails={initSync.emails} />
      {state === "list" && (
        <div className={CARD_CLASS}>
          <ul id={listId} className="divide-y divide-hairline">
            {shown.map((item) => (
              <li key={item.id}>
                <NeedsYouRow
                  item={item}
                  accountCount={accountCount}
                  onReview={(actionId) => setReviewing(actionId)}
                />
              </li>
            ))}
          </ul>
          {items.length > NEEDS_YOU_VISIBLE_ROWS && (
            <div className="border-t border-hairline px-2 py-1">
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={expanded}
                aria-controls={listId}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded
                  ? t("today.needsYou.showFewer")
                  : t("today.needsYou.showMore", { count: String(more) })}
              </Button>
            </div>
          )}
        </div>
      )}
      {state === "list" && needsYou.data && needsYou.data.incomplete.length > 0 && (
        <IncompleteNote onRetry={needsYou.retry} />
      )}
      {hasApprovals && (
        <NeedsYouReview
          actionId={reviewing}
          onClose={() => setReviewing(null)}
          onApproved={onApproved}
          onHeldChange={setHeld}
        />
      )}
    </section>
  );
}

function StateBody({
  state,
  needsYou,
  time,
  emails,
}: {
  state: NeedsYouState;
  needsYou: NeedsYouProps["needsYou"];
  time: TimeContext;
  emails: number;
}) {
  const { t } = useT();
  switch (state) {
    case "loading":
      return (
        <div className={CARD_CLASS}>
          <MailRowsSkeleton rows={3} label={t("today.needsYou.loading")} />
        </div>
      );
    case "failed":
      return (
        <div className={CARD_CLASS}>
          <BlockError inset message={t("today.needsYou.error")} onRetry={needsYou.retry} />
        </div>
      );
    case "sorting":
      return (
        <div className={`${CARD_CLASS} px-4`}>
          <SortingLine emails={emails} />
        </div>
      );
    case "empty":
      return (
        <NothingNeedsYou
          time={time}
          incomplete={(needsYou.data?.incomplete.length ?? 0) > 0}
          onRetry={needsYou.retry}
        />
      );
    default:
      return null;
  }
}

/** First run: the first sync is still reading mail. Only counts the server gave. */
function SortingLine({ emails }: { emails: number }) {
  const { t } = useT();
  return (
    <p role="status" className="py-3 text-role-body text-ink-2 [word-break:keep-all]">
      {emails > 0
        ? t("today.needsYou.sortingCount", { count: String(emails) })
        : t("today.needsYou.sorting")}
    </p>
  );
}

/** Zero, said plainly, with what comes next: the next event and the Queue lane. */
function NothingNeedsYou({
  time,
  incomplete,
  onRetry,
}: {
  time: TimeContext;
  incomplete: boolean;
  onRetry: () => void;
}) {
  const { t } = useT();
  const calendar = useTodayEvents(time.now, time.timeZone, true);
  const { counts } = useLaneCounts(true);
  const queued = laneThreads(counts, "QUEUE");
  return (
    <div className={`${CARD_CLASS} flex flex-col gap-2 px-4 py-3`}>
      {/* An incomplete zero is not a zero: say what is missing instead. */}
      {incomplete ? (
        <IncompleteNote onRetry={onRetry} />
      ) : (
        <p className="text-role-body text-ink">{t("today.needsYou.none")}</p>
      )}
      {!calendar.failed && <NextEvents events={calendar.events} time={time} compact />}
      {queued !== null && queued > 0 && (
        <Link
          href={MAIL_HREF}
          onClick={() => preselectMailLane("QUEUE")}
          className="focus-ring inline-flex min-h-9 items-center self-start rounded-control text-role-meta text-accent-deep hover:underline pointer-coarse:min-h-11"
        >
          {t("today.needsYou.queued", { count: String(queued) })}
        </Link>
      )}
    </div>
  );
}

function IncompleteNote({ onRetry }: { onRetry: () => void }) {
  const { t } = useT();
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3">
      <p className="min-w-0 flex-1 py-2 text-role-meta text-ink-3 [word-break:keep-all]">
        {t("today.needsYou.incomplete")}
      </p>
      <Button variant="ghost" size="sm" onClick={onRetry}>
        {t("today.retry")}
      </Button>
    </div>
  );
}

interface NeedsYouRowProps {
  item: NeedsYouItem;
  accountCount: number;
  onReview: (actionId: string) => void;
}

export function NeedsYouRow({ item, accountCount, onReview }: NeedsYouRowProps) {
  const { t } = useT();
  const titleId = useId();
  const intent = rowIntent(item);
  const account = rowAccountLabel(item, accountCount);
  const actionLabel = t(actionLabelKey(item.primaryAction));

  return (
    <div
      data-kind={item.kind}
      data-overdue={item.overdue || undefined}
      className="relative flex min-h-row-list items-center gap-3 py-2.5 pr-3 pl-4"
    >
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 ${railClass(item.kind)}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex min-w-0 items-baseline gap-1.5 text-role-caption text-ink-3">
          <span className="shrink-0">{t(kindLabelKey(item.kind))}</span>
          {account && (
            <>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 truncate">{account}</span>
            </>
          )}
        </p>
        <p id={titleId} className="truncate text-role-body font-medium text-ink">
          {item.title || t("today.mail.noSubject")}
        </p>
        {item.why && (
          <p
            className={`line-clamp-2 text-role-meta [word-break:keep-all] ${item.overdue ? "text-state-danger-ink" : "text-ink-2"}`}
          >
            {item.why}
          </p>
        )}
      </div>
      {intent.kind === "review" ? (
        <Button
          variant="secondary"
          size="sm"
          aria-describedby={titleId}
          onClick={() => onReview(intent.actionId)}
        >
          {actionLabel}
        </Button>
      ) : (
        <Link href={intent.href} aria-describedby={titleId} className={ACTION_LINK_CLASS}>
          {actionLabel}
        </Link>
      )}
    </div>
  );
}
