"use client";

/**
 * EventPeek (calendar.md §6) — the selected event beside the grid: when (in the
 * display zone), which account / calendar, where, guests, overlaps, Join (https
 * on a safe host only, lib/meeting-link.ts), Edit (opens the composer) and
 * Delete (confirmed: it removes the event from the provider too). A read-only
 * linked calendar's event says so and offers neither. "Open details" keeps the
 * full page (/calendar/[id]: prep, related mail) one click away.
 */

import Link from "next/link";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { safeMeetingHref } from "../../lib/meeting-link";
import Button from "../ui/button";
import Dialog from "../ui/dialog";
import type { CalendarEventV2 } from "./calendar-v2-api";

export interface EventPeekProps {
  event: CalendarEventV2;
  whenLabel: string;
  accountLabel: string | null;
  color: string | null;
  overlapsWith: readonly string[];
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}

export function EventPeek({
  event,
  whenLabel,
  accountLabel,
  color,
  overlapsWith,
  onClose,
  onEdit,
  onDelete,
}: EventPeekProps) {
  const { t } = useT();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const join = safeMeetingHref(event.meetingLink);
  const readOnly = event.readOnly === true;

  return (
    <aside
      aria-labelledby="calendar-peek-title"
      className="flex w-full flex-col gap-3 rounded-card border border-hairline bg-surface-panel p-4"
    >
      <div className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-1 h-5 w-[3px] shrink-0 rounded-full"
          style={{ backgroundColor: color ?? "var(--color-accent)" }}
        />
        <h2 id="calendar-peek-title" className="min-w-0 flex-1 text-role-head text-ink">
          {event.title || t("common.untitled")}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={t("calendar.v2.closePeek")}
        >
          ×
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-role-body">
        <dt className="text-ink-3">{t("calendar.v2.peek.when")}</dt>
        <dd className="text-ink">{whenLabel}</dd>
        {accountLabel && (
          <>
            <dt className="text-ink-3">{t("calendar.v2.peek.calendar")}</dt>
            <dd className="min-w-0 truncate text-ink">
              {accountLabel}
              {readOnly && <span className="text-ink-2"> · {t("calendar.v2.readOnly")}</span>}
            </dd>
          </>
        )}
        {event.location && (
          <>
            <dt className="text-ink-3">{t("calendar.v2.peek.where")}</dt>
            <dd className="min-w-0 break-words text-ink">{event.location}</dd>
          </>
        )}
        {event.attendees && event.attendees.length > 0 && (
          <>
            <dt className="text-ink-3">{t("calendar.v2.peek.guests")}</dt>
            <dd className="min-w-0 break-words text-ink">
              {event.attendees.map((a) => a.email).join(", ")}
            </dd>
          </>
        )}
      </dl>
      {overlapsWith.length > 0 && (
        <p className="rounded-control border border-state-warn-line bg-state-warn-bg px-2 py-1 text-role-meta text-state-warn-ink">
          ⚠ {t("calendar.v2.overlapsWith", { titles: overlapsWith.join(", ") })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {join && (
          <a
            href={join}
            target="_blank"
            rel="noopener noreferrer"
            className="focus-ring inline-flex min-h-9 items-center rounded-control bg-accent-solid px-3 text-role-label text-accent-solid-ink hover:bg-accent-solid-hover pointer-coarse:min-h-11"
          >
            {t("calendar.v2.join")}
          </a>
        )}
        {!readOnly && (
          <Button variant="secondary" onClick={onEdit}>
            {t("calendar.v2.edit")}
          </Button>
        )}
        <Link
          href={`/calendar/${event.id}`}
          className="focus-ring inline-flex min-h-9 items-center rounded-control px-2 text-role-label text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
        >
          {t("calendar.v2.openDetails")}
        </Link>
        {!readOnly && (
          <Button variant="ghost" onClick={() => setConfirming(true)} className="ml-auto">
            {t("calendar.v2.delete")}
          </Button>
        )}
      </div>
      {readOnly && <p className="text-role-meta text-ink-2">{t("calendar.v2.readOnlyHint")}</p>}
      <Dialog
        open={confirming}
        alert
        onClose={() => setConfirming(false)}
        dismissible={!deleting}
        title={t("calendar.v2.deleteTitle")}
        description={t("calendar.v2.deleteBody", { title: event.title || t("common.untitled") })}
        footer={
          <>
            <Button variant="secondary" disabled={deleting} onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              onClick={async () => {
                setDeleting(true);
                try {
                  await onDelete();
                  setConfirming(false);
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {t("calendar.v2.delete")}
            </Button>
          </>
        }
      />
    </aside>
  );
}
