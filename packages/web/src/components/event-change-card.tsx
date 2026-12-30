"use client";

// Confirm card for a change the chat assistant prepared to an existing event
// (S6, R7): an edit shows only the fields that change (old → new) and
// "Apply"; a delete shows the event and "Delete". Nothing is written until the
// user taps here, and then only through PATCH / DELETE /api/calendar/:id with
// the card's draftId: the server applies the change the card SHOWED, at most
// once, and refuses it when the event changed or vanished since (stale card).
// The card is rendered by EventDraftCard when the stored draft has a `kind`.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { API_BASE, authHeaders } from "../lib/api";
import { useT } from "../lib/i18n";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { trackWrite } from "../lib/writes-in-flight";
import { formatDraftRange } from "./event-draft-card";
import Button from "./ui/button";

/** An event as the card saw it. Timed: ISO instants. All-day: dates, end exclusive (D1). */
export interface EventSnapshot {
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
}

export interface EventChangeDraft {
  kind: "update" | "delete";
  eventId: string;
  before: EventSnapshot;
  /** Update only: the new value of each changed field. */
  changes?: Partial<EventSnapshot>;
  timeZone?: string;
  draftId?: string;
  /** Set by the server once applied, so a reloaded card reads Updated / Deleted. */
  appliedAt?: string;
}

/** What the card can say about itself. */
export type ChangeCardState =
  | "idle"
  | "working"
  | "done"
  | "stale"
  | "gone"
  | "readOnly"
  | "paywalled"
  | "error";

/** The event as it will read once the change is applied. */
export function snapshotAfter(draft: EventChangeDraft): EventSnapshot {
  return { ...draft.before, ...(draft.changes ?? {}) };
}

function sameInstant(a: string, b: string): boolean {
  const left = Date.parse(a);
  return !Number.isNaN(left) && left === Date.parse(b);
}

/**
 * True when the event still reads as the card's snapshot (the server makes
 * the same check before it writes). All-day rows come back as UTC-midnight
 * instants, which parse to the same moment as the snapshot's dates.
 */
export function snapshotMatches(
  before: EventSnapshot,
  event: {
    title: string;
    startTime: string;
    endTime: string;
    allDay?: boolean;
    location?: string | null;
    description?: string | null;
  },
): boolean {
  return (
    event.title === before.title &&
    (event.allDay ?? false) === before.allDay &&
    sameInstant(before.startTime, event.startTime) &&
    sameInstant(before.endTime, event.endTime) &&
    (event.location ?? null) === before.location &&
    (event.description ?? null) === before.description
  );
}

/** The rows an update card lists: only fields that change; start and end read as one "When". */
export function changedFields(
  draft: EventChangeDraft,
): Array<"title" | "when" | "location" | "description"> {
  const changes = draft.changes ?? {};
  const rows: Array<"title" | "when" | "location" | "description"> = [];
  if (changes.title !== undefined) rows.push("title");
  if (
    changes.startTime !== undefined ||
    changes.endTime !== undefined ||
    changes.allDay !== undefined
  ) {
    rows.push("when");
  }
  if (changes.location !== undefined) rows.push("location");
  if (changes.description !== undefined) rows.push("description");
  return rows;
}

/** A write's answer as the card's next state. */
export function stateForResponse(status: number, code: string | undefined): ChangeCardState {
  if (status >= 200 && status < 300) return "done";
  if (status === 402 || status === 403) return "paywalled";
  if (status === 404) return "gone";
  if (status === 409) return code === "DRAFT_STALE" ? "stale" : "readOnly";
  return "error";
}

/** The live event behind the card: null when it is gone (404). */
async function fetchEvent(eventId: string) {
  const res = await fetch(`${API_BASE}/api/calendar/${encodeURIComponent(eventId)}`, {
    headers: authHeaders(),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status}`);
  return (await res.json()) as Parameters<typeof snapshotMatches>[1];
}

export default function EventChangeCard({ draft }: { draft: EventChangeDraft }) {
  const queryClient = useQueryClient();
  const { t, locale } = useT();
  const displayZone = useDisplayTimeZone();
  const [state, setState] = useState<ChangeCardState>(draft.appliedAt ? "done" : "idle");
  const isDelete = draft.kind === "delete";
  const allDayLabel = t("chat.eventDraft.allDay");
  const when = (snapshot: EventSnapshot) =>
    formatDraftRange(snapshot, displayZone, allDayLabel, locale);

  // A card made earlier may be stale before it is tapped: say so up front.
  // The write route checks again, so this only saves the user a dead tap.
  const live = useQuery({
    queryKey: [...queryKeys.calendar.all, "chat-change", draft.eventId],
    queryFn: () => fetchEvent(draft.eventId),
    enabled: state === "idle" && !draft.appliedAt,
    staleTime: 30_000,
    retry: false,
  });
  let shown = state;
  if (state === "idle" && live.isSuccess) {
    if (live.data === null) shown = "gone";
    else if (!snapshotMatches(draft.before, live.data)) shown = "stale";
  }

  const apply = async () => {
    if (!draft.draftId || state === "working") return;
    setState("working");
    try {
      const url = `${API_BASE}/api/calendar/${encodeURIComponent(draft.eventId)}`;
      const res = await trackWrite(
        isDelete
          ? fetch(`${url}?draftId=${encodeURIComponent(draft.draftId)}`, {
              method: "DELETE",
              headers: authHeaders(),
            })
          : fetch(url, {
              method: "PATCH",
              headers: authHeaders(),
              // The server applies the change it stored with the card, never fields from here.
              body: JSON.stringify({ draftId: draft.draftId }),
            }),
      );
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      const next = stateForResponse(res.status, body?.code);
      if (next === "error") throw new Error(`API ${res.status}`);
      if (next === "done") void queryClient.invalidateQueries({ queryKey: queryKeys.calendar.all });
      setState(next);
    } catch (err) {
      console.error("[EVENT] event change failed:", err);
      captureClientError(err);
      setState("error");
    }
  };

  const after = snapshotAfter(draft);
  const fieldLabel = {
    title: t("calendar.chatEdit.fieldTitle"),
    when: t("calendar.chatEdit.fieldWhen"),
    location: t("calendar.chatEdit.fieldLocation"),
    description: t("calendar.chatEdit.fieldDescription"),
  };
  const shownValue = (snapshot: EventSnapshot, field: keyof typeof fieldLabel): string => {
    if (field === "when") return when(snapshot);
    const value = snapshot[field];
    return value ? value : t("calendar.chatEdit.none");
  };
  const done = shown === "done";
  const closed = done || shown === "stale" || shown === "gone" || shown === "readOnly";

  return (
    <div className="mt-2 rounded-card border border-hairline bg-surface-panel p-3 text-role-body">
      <span
        className={`inline-flex rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${
          isDelete ? "bg-state-danger-bg text-state-danger-ink" : "bg-accent/10 text-accent-deep"
        }`}
      >
        {isDelete ? t("calendar.chatEdit.deleteBadge") : t("calendar.chatEdit.updateBadge")}
      </span>

      <p className={`mt-1.5 font-medium text-ink ${isDelete && done ? "line-through" : ""}`}>
        {draft.before.title}
      </p>
      {isDelete ? (
        <>
          <p className="mt-0.5 text-ink-2">{when(draft.before)}</p>
          {draft.before.location && <p className="mt-0.5 text-ink-2">{draft.before.location}</p>}
        </>
      ) : (
        <dl className="mt-1 space-y-1">
          {changedFields(draft).map((field) => (
            <div key={field}>
              <dt className="text-role-caption text-ink-3">{fieldLabel[field]}</dt>
              <dd className="text-ink-2">
                <span className="text-ink-3 line-through">{shownValue(draft.before, field)}</span>
                <span aria-hidden="true"> → </span>
                <span className="sr-only">{t("calendar.chatEdit.becomes")}</span>
                <span className="font-medium text-ink">{shownValue(after, field)}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-2" role="status" aria-live="polite">
        {done && (
          <p className="text-state-ok-ink">
            {isDelete ? t("calendar.chatEdit.deleted") : t("calendar.chatEdit.updated")}
          </p>
        )}
        {shown === "stale" && <p className="text-state-warn-ink">{t("calendar.chatEdit.stale")}</p>}
        {shown === "gone" && <p className="text-state-warn-ink">{t("calendar.chatEdit.gone")}</p>}
        {shown === "readOnly" && <p className="text-ink-2">{t("calendar.chatEdit.readOnly")}</p>}
        {shown === "paywalled" && (
          <p className="text-ink-2">
            {t("draft.paywall")}{" "}
            <Link href="/billing" className="focus-ring text-accent-deep underline">
              {t("draft.seePlans")}
            </Link>
          </p>
        )}
      </div>

      {!closed && shown !== "paywalled" && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button
            variant={isDelete ? "danger" : "primary"}
            onClick={() => void apply()}
            loading={shown === "working"}
            disabled={!draft.draftId}
          >
            {shown === "working"
              ? isDelete
                ? t("calendar.chatEdit.deleting")
                : t("calendar.chatEdit.applying")
              : isDelete
                ? t("calendar.chatEdit.delete")
                : t("calendar.chatEdit.apply")}
          </Button>
          {!draft.draftId && (
            <p className="text-role-caption text-ink-2">{t("calendar.chatEdit.unavailable")}</p>
          )}
          {shown === "error" && (
            <p className="text-state-danger-ink" role="alert">
              {t("draft.error")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
