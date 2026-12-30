/**
 * Accept / Maybe / Decline on an invitation (mobile stage 2c,
 * routes/calendar-rsvp.ts behind CALENDAR_RSVP_ENABLED). Shown only for an
 * upcoming event on the primary Google calendar that lists the user as a guest:
 * the server says so (`canRsvp`), and while the flag is off the read 404s and
 * nothing renders. An answer changes only the user's own status and emails no
 * one. Decline asks once more, because it can take the event off the list.
 */
import type { CalendarRsvpAnswer } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { hk, useEventRsvp } from "../../api/queries-hub";
import type { CalendarEventWire } from "../../api/wire";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { useRouter } from "../../router/Router";

const ANSWERS: readonly CalendarRsvpAnswer[] = ["accepted", "tentative", "declined"];

/** An event the server can say "invited or not" about: one on the primary Google calendar. */
export function onPrimaryGoogle(event: CalendarEventWire): boolean {
  return !event.readOnly && event.provider === "GOOGLE" && !event.sourceAccountId;
}

export function RsvpBar({ event, past }: { event: CalendarEventWire; past: boolean }) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const titleId = useId();
  const mayAnswer = !past && onPrimaryGoogle(event);
  const query = useEventRsvp(event.id, mayAnswer);
  const [busy, setBusy] = useState<CalendarRsvpAnswer | null>(null);
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [failed, setFailed] = useState(false);

  const status = query.data;
  // Edit asks for past events too, so an answer can be there without a question.
  if (!mayAnswer || !status?.canRsvp) return null;
  const current = status.response;

  const choose = async (answer: CalendarRsvpAnswer) => {
    if (busy || answer === current) return;
    if (answer === "declined" && !confirmDecline) {
      setConfirmDecline(true);
      return;
    }
    setConfirmDecline(false);
    setFailed(false);
    setBusy(answer);
    try {
      const next = await getServices().ep.calendar.answer(event.id, answer);
      queryClient.setQueryData(hk.calendarRsvp(event.id), next);
      if (next.removed) {
        // The year too, which is otherwise kept for a day. Not the event itself:
        // it is gone, and asking for it again would only hold this up.
        await queryClient.invalidateQueries({
          queryKey: ["calendar"],
          predicate: (query) => query.queryKey[2] !== event.id,
        });
        navigate({ name: "calendar" });
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const note = failed
    ? t("calendar.rsvp.failed")
    : confirmDecline
      ? t("calendar.rsvp.confirmNote")
      : current && current !== "needsAction"
        ? t("calendar.rsvp.current", { answer: t(`calendar.rsvp.${current}`) })
        : t("calendar.rsvp.note");

  return (
    <section className="rsvp" aria-labelledby={titleId}>
      <h2 id={titleId} className="rsvp__title">
        {t("calendar.rsvp.title")}
      </h2>
      <div className="chip-row" role="group" aria-labelledby={titleId}>
        {ANSWERS.map((answer) => (
          <button
            key={answer}
            type="button"
            className="chip rsvp__option"
            data-answer={answer}
            aria-pressed={current === answer}
            disabled={busy !== null}
            onClick={() => void choose(answer)}
          >
            {busy === answer
              ? t("calendar.rsvp.saving")
              : answer === "declined" && confirmDecline
                ? t("calendar.rsvp.confirmDecline")
                : t(`calendar.rsvp.${answer}`)}
          </button>
        ))}
        {confirmDecline ? (
          <button
            type="button"
            className="chip rsvp__cancel"
            onClick={() => setConfirmDecline(false)}
          >
            {t("calendar.rsvp.cancel")}
          </button>
        ) : null}
      </div>
      <p className={`rsvp__note${failed ? " rsvp__note--error" : ""}`} role="status">
        {note}
      </p>
    </section>
  );
}
