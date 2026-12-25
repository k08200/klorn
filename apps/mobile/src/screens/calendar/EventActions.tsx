/**
 * Edit and Delete on an event's page (VITE_EVENT_EDIT). Both change the user's
 * real calendar, so nothing is written before Save in the edit sheet or Delete
 * in the confirm sheet. A linked calendar's event is view only, and an
 * invitation offers no Edit: it is the organiser's, so a change would not hold.
 * Neither emails anyone.
 */
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useState } from "react";
import { isApiError } from "../../api/client";
import { hk, useEventRsvp } from "../../api/queries-hub";
import type { CalendarEventWire } from "../../api/wire";
import { getServices } from "../../app/services";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { useRouter } from "../../router/Router";
import { Icon } from "../../ui/Icon";
import { PlansLink } from "../../ui/PlansLink";
import { Sheet } from "../../ui/Sheet";
import { notify } from "../../ui/StatusNote";
import { Switch } from "../../ui/Switch";
import { type EventEditForm, editFormOf, moveStartDay, patchOf } from "./edit-model";
import { type DayKey, eventDayKey, saveStateAfterFailure } from "./model";
import { mayTakeAnswer } from "./RsvpBar";

type WriteState = "idle" | "busy" | "paywalled" | "error" | "gone" | "unknown";

function failureOf(err: unknown): WriteState {
  // No answer (offline or a timeout): the server may have done it all the same.
  if (isApiError(err) && err.isOffline) return "unknown";
  if (isApiError(err) && err.status === 404) return "gone";
  return saveStateAfterFailure(err);
}

/** After a lost answer: the calendar and the open event as the server has them now. */
function reread(queryClient: QueryClient, id: string) {
  void queryClient.invalidateQueries({ queryKey: ["calendar"] });
  getServices()
    .ep.calendar.event(id)
    .then((now) => queryClient.setQueryData(hk.calendarEvent(id), now))
    .catch(() => {});
}

function WriteProblem({ state, error }: { state: WriteState; error: MessageKey }) {
  const { t } = useI18n();
  if (state === "paywalled") {
    return (
      <p className="form-note" role="status">
        {t("calendar.edit.paywall")} <PlansLink />
      </p>
    );
  }
  if (state !== "error" && state !== "gone" && state !== "unknown") return null;
  return (
    <p className="form-error" role="alert">
      {t(
        state === "gone"
          ? "calendar.detail.gone"
          : state === "unknown"
            ? "calendar.edit.unknown"
            : error,
      )}
    </p>
  );
}

interface EventActionsProps {
  event: CalendarEventWire;
  past: boolean;
  zone: string;
  /** The event moved to this day. */
  onMoved: (day: DayKey) => void;
}

export function EventActions({ event, past, zone, onMoved }: EventActionsProps) {
  const { t } = useI18n();
  const rsvp = useEventRsvp(event.id, mayTakeAnswer(event, past));
  const [sheet, setSheet] = useState<"edit" | "delete" | null>(null);
  if (event.readOnly) return null;
  const close = () => setSheet(null);
  return (
    <div className="event-detail__actions">
      {rsvp.data?.canRsvp ? null : (
        <button type="button" className="button button--quiet" onClick={() => setSheet("edit")}>
          <Icon name="pencil" size={18} />
          {t("calendar.edit.open")}
        </button>
      )}
      <button type="button" className="button button--quiet" onClick={() => setSheet("delete")}>
        <Icon name="trash" size={18} />
        {t("calendar.delete.open")}
      </button>
      <EditEventSheet
        open={sheet === "edit"}
        onClose={close}
        event={event}
        zone={zone}
        onMoved={onMoved}
      />
      <DeleteEventSheet open={sheet === "delete"} onClose={close} event={event} />
    </div>
  );
}

function EditEventSheet({
  open,
  onClose,
  event,
  zone,
  onMoved,
}: Omit<EventActionsProps, "past"> & { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const formId = useId();
  const [before, setBefore] = useState<EventEditForm>(() => editFormOf(event, zone));
  const [form, setForm] = useState(before);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [state, setState] = useState<WriteState>("idle");

  // The event as it is now, each time the sheet opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on open
  useEffect(() => {
    if (!open) return;
    const fresh = editFormOf(event, zone);
    setBefore(fresh);
    setForm(fresh);
    setProblem(null);
    setState("idle");
  }, [open]);

  const set = (patch: Partial<EventEditForm>) => setForm((f) => ({ ...f, ...patch }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (state === "busy") return;
    const result = patchOf(before, form, zone);
    if (result.problem) {
      setProblem(
        result.problem === "title" ? "calendar.new.problem.title" : "calendar.new.problem.time",
      );
      return;
    }
    setProblem(null);
    if (Object.keys(result.patch).length === 0) {
      onClose();
      return;
    }
    setState("busy");
    try {
      const saved = await getServices().ep.calendar.update(event.id, result.patch);
      // The answer is the bare row: keep what only the list knows (its source).
      const next: CalendarEventWire = {
        ...event,
        title: saved.title,
        startTime: saved.startTime,
        endTime: saved.endTime,
        location: saved.location,
        allDay: saved.allDay,
      };
      queryClient.setQueryData(hk.calendarEvent(event.id), next);
      void queryClient.invalidateQueries({ queryKey: ["calendar"] });
      const day = eventDayKey(next, zone);
      if (day !== eventDayKey(event, zone)) onMoved(day);
      notify(t("calendar.edit.saved"));
      onClose();
    } catch (err) {
      const failure = failureOf(err);
      setState(failure);
      if (failure === "unknown") reread(queryClient, event.id);
    }
  };

  return (
    <Sheet
      closeButton
      open={open}
      onClose={onClose}
      title={t("calendar.edit.title")}
      footer={
        <>
          <button type="button" className="button button--quiet" onClick={onClose}>
            {t("settings.ui.cancel")}
          </button>
          <button
            type="submit"
            form={formId}
            className="button button--primary"
            disabled={state === "busy"}
          >
            {t(state === "busy" ? "calendar.draft.saving" : "calendar.edit.save")}
          </button>
        </>
      }
    >
      <form id={formId} className="new-event" onSubmit={(e) => void save(e)} noValidate>
        <label className="form-field">
          <span className="form-field__label">{t("calendar.new.eventTitle")}</span>
          <input
            type="text"
            value={form.title}
            onChange={(e) => set({ title: e.target.value })}
            maxLength={300}
            required
            data-autofocus
          />
        </label>
        <label className="new-event__switch">
          <span>{t("calendar.allDay")}</span>
          <Switch checked={form.allDay} onChange={(allDay) => set({ allDay })} />
        </label>
        <div className="form-row event-edit__when">
          <label className="form-field">
            <span className="form-field__label">{t("calendar.edit.startDate")}</span>
            <input
              type="date"
              value={form.day}
              onChange={(e) => e.target.value && setForm(moveStartDay(form, e.target.value))}
              required
            />
          </label>
          {form.allDay ? null : (
            <label className="form-field">
              <span className="form-field__label">{t("calendar.new.start")}</span>
              <input
                type="time"
                value={form.start}
                onChange={(e) => set({ start: e.target.value })}
              />
            </label>
          )}
        </div>
        <div className="form-row event-edit__when">
          <label className="form-field">
            <span className="form-field__label">{t("calendar.edit.endDate")}</span>
            <input
              type="date"
              value={form.endDay}
              onChange={(e) => e.target.value && set({ endDay: e.target.value })}
              required
            />
          </label>
          {form.allDay ? null : (
            <label className="form-field">
              <span className="form-field__label">{t("calendar.new.end")}</span>
              <input type="time" value={form.end} onChange={(e) => set({ end: e.target.value })} />
            </label>
          )}
        </div>
        <label className="form-field">
          <span className="form-field__label">{t("calendar.new.location")}</span>
          <input
            type="text"
            value={form.location}
            onChange={(e) => set({ location: e.target.value })}
          />
        </label>
        <p className="form-field__hint">{t("calendar.edit.fine")}</p>
        {problem ? (
          <p className="form-error" role="alert">
            {t(problem)}
          </p>
        ) : null}
        <WriteProblem state={state} error="calendar.draft.error" />
      </form>
    </Sheet>
  );
}

function DeleteEventSheet({
  open,
  onClose,
  event,
}: {
  open: boolean;
  onClose: () => void;
  event: CalendarEventWire;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const [state, setState] = useState<WriteState>("idle");

  useEffect(() => {
    if (open) setState("idle");
  }, [open]);

  const remove = async () => {
    setState("busy");
    try {
      await getServices().ep.calendar.remove(event.id);
    } catch (err) {
      const failure = failureOf(err);
      // Already gone (deleted elsewhere, or an answer that was lost): that is what was asked.
      if (failure !== "gone") {
        setState(failure);
        if (failure === "unknown") reread(queryClient, event.id);
        return;
      }
    }
    onClose();
    navigate({ name: "calendar" });
    notify(t("calendar.delete.done"));
    queryClient.removeQueries({ queryKey: hk.calendarEvent(event.id) });
    void queryClient.invalidateQueries({ queryKey: ["calendar"] });
  };

  return (
    <Sheet
      closeButton
      open={open}
      onClose={onClose}
      title={t("calendar.delete.title")}
      subtitle={event.title}
      footer={
        <>
          <button
            type="button"
            className="button button--quiet"
            onClick={onClose}
            disabled={state === "busy"}
            data-autofocus
          >
            {t("settings.ui.cancel")}
          </button>
          <button
            type="button"
            className="button button--danger"
            onClick={() => void remove()}
            disabled={state === "busy"}
          >
            {t(state === "busy" ? "calendar.delete.busy" : "calendar.delete.confirm")}
          </button>
        </>
      }
    >
      <p>{t("calendar.delete.body")}</p>
      <WriteProblem state={state} error="calendar.delete.error" />
    </Sheet>
  );
}
