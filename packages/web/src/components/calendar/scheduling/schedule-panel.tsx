"use client";

/**
 * SchedulePanel (calendar.md §6 SchedulingPanel; vocabulary "Schedule") — for the
 * mail reader. The times a mail proposes (`GET /api/email/:id/scheduling`), each
 * QUOTED from the mail and checked against the user's calendar ("Free for you"
 * / "Conflicts with …") and, when visible, the sender's. "Use this time" opens
 * the event composer inline, prefilled; nothing is saved or sent until the user
 * saves (and invitations only with the composer's explicit toggle). "Propose
 * other times" opens Find a time with the sender filled in; its result can be
 * inserted into a reply through `onInsertTimes` — the reply itself is still
 * sent through Approvals, never from here.
 *
 * Mounting (owned by the mail session — this folder only exports it):
 *
 *   import { calendarFlagsOf } from "@/components/calendar/calendars-model";
 *   import { SchedulePanel } from "@/components/calendar/scheduling";
 *   const { user } = useAuth();
 *   {calendarFlagsOf(user).schedulingPanel && (
 *     <SchedulePanel emailId={email.id} subject={email.subject}
 *       onInsertTimes={(text) => appendToReplyDraft(text)} />
 *   )}
 *
 * Renders nothing (no box, no heading) while SCHEDULING_PANEL is closed to the
 * user (the route 404s), or when the mail proposes no time.
 */

import type { SchedulingSlot } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import Button from "../../ui/button";
import { type SavedEvent, useCalendarList, useSchedulingProposal } from "../calendar-v2-api";
import { railAccounts, writableCalendars } from "../calendars-model";
import { type ComposerDraft, draftForSpan } from "../composer/composer-model";
import { EventComposerForm } from "../composer/event-composer";
import { FindATimePanel } from "../find-a-time/find-a-time-panel";
import { formatTime } from "../month-utils";
import { dayKeyIn, noonOfKey } from "../zoned-time";
import {
  draftForSlot,
  mineStatusKey,
  orderedSlots,
  senderStatusKey,
  titleFromSubject,
  unresolvedKey,
} from "./schedule-model";

export interface SchedulePanelProps {
  emailId: string;
  /** The mail's subject: the draft event's default title. */
  subject?: string | null;
  /** Insert proposed times into the reply draft (the mail reader owns the draft). */
  onInsertTimes?: (text: string) => void;
  /** Called after an event is saved from the panel. */
  onSaved?: (event: SavedEvent) => void;
}

export function SchedulePanel({ emailId, subject, onInsertTimes, onSaved }: SchedulePanelProps) {
  const { t, locale } = useT();
  const displayZone = useDisplayTimeZone();
  const queryClient = useQueryClient();
  const proposal = useSchedulingProposal(emailId);
  const calendars = useCalendarList(proposal.isSuccess);
  const [composing, setComposing] = useState<ComposerDraft | null>(null);
  const [finding, setFinding] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const data = proposal.data;
  // Closed to this user, not a MEETING-ish mail, or nothing proposed: no panel.
  if (!data || (data.slots.length === 0 && data.unresolved.length === 0)) return null;

  const writable = writableCalendars(railAccounts(calendars.data));
  const title = titleFromSubject(subject) || t("calendar.v2.schedule.defaultTitle");
  const day = (slot: SchedulingSlot) =>
    new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(noonOfKey(dayKeyIn(new Date(slot.start), displayZone)));
  const range = (slot: SchedulingSlot) =>
    `${formatTime(new Date(slot.start), displayZone, locale)}–${formatTime(new Date(slot.end), displayZone, locale)}`;

  return (
    <section
      aria-labelledby={`schedule-${emailId}`}
      className="flex flex-col gap-3 rounded-card border border-hairline bg-surface-panel p-4"
    >
      <h2 id={`schedule-${emailId}`} className="text-role-head text-ink">
        {t("calendar.v2.schedule.title")}
      </h2>

      {saved && (
        <p
          role="status"
          className="rounded-control border border-state-ok-line bg-state-ok-bg px-2 py-1 text-role-meta text-state-ok-ink"
        >
          {saved}
        </p>
      )}

      {composing ? (
        <EventComposerForm
          initial={composing}
          calendars={writable}
          events={[]}
          displayZone={displayZone}
          sourceLabel={t("calendar.v2.schedule.fromMail")}
          onCancel={() => setComposing(null)}
          onSaved={(event) => {
            setComposing(null);
            setSaved(
              event.invitesSent
                ? t("calendar.v2.savedInvited", { title: event.title })
                : t("calendar.v2.saved", { title: event.title }),
            );
            void queryClient.invalidateQueries({ queryKey: ["calendar"] });
            onSaved?.(event);
          }}
        />
      ) : finding ? (
        <FindATimePanel
          todayKey={dayKeyIn(new Date(), displayZone)}
          displayZone={displayZone}
          initialPeople={data.senderEmail ?? ""}
          onClose={() => setFinding(false)}
          onInsertTimes={onInsertTimes}
          onDraft={(slot, emails) => {
            setFinding(false);
            setComposing(
              draftForSpan(new Date(slot.start), new Date(slot.end), data.timeZone, {
                title,
                sourceEmailId: data.emailId,
                calendarRef: data.calendarFallback ? null : data.defaultRef,
                guests: emails,
                sendInvites: false,
              }),
            );
          }}
        />
      ) : (
        <>
          {data.slots.length > 0 && (
            <ul className="flex flex-col gap-2">
              {orderedSlots(data.slots).map((slot) => (
                <li key={slot.start} className="rounded-control border border-hairline p-2">
                  <blockquote className="line-clamp-2 text-role-meta text-ink-2">
                    “{slot.quote}”
                  </blockquote>
                  <p className="mt-1 text-role-body text-ink">
                    {day(slot)} · {range(slot)}
                  </p>
                  <p
                    className={`text-role-meta ${
                      slot.mine.status === "free" ? "text-state-ok-ink" : "text-state-warn-ink"
                    }`}
                  >
                    {slot.mine.status === "free" ? "✓ " : "⚠ "}
                    {t(mineStatusKey(slot), {
                      list: slot.mine.conflicts.map((c) => c.title).join(", "),
                    })}
                    {" · "}
                    <span className="text-ink-2">{t(senderStatusKey(slot))}</span>
                  </p>
                  <div className="mt-1.5">
                    <Button
                      variant={slot.mine.status === "free" ? "primary" : "secondary"}
                      size="sm"
                      onClick={() => setComposing(draftForSlot(data, slot, title))}
                    >
                      {t("calendar.v2.schedule.useTime")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data.unresolved.length > 0 && (
            <ul className="flex flex-col gap-1">
              {data.unresolved.map((u) => (
                <li key={u.quote} className="text-role-meta text-ink-2">
                  “{u.quote}” — {t(unresolvedKey(u.question))}
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button variant="secondary" onClick={() => setFinding(true)}>
              {t("calendar.v2.schedule.propose")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export default SchedulePanel;
