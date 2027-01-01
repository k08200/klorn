"use client";

import type { ChecklistDue } from "@klorn/contract";
import { useId } from "react";
import { dueFromFields } from "../../lib/checklist";
import { useT } from "../../lib/i18n";

interface Fields {
  date: string;
  time: string;
}

/** The time, and what it means for notifications. */
export function TimeField({
  due: { date, time },
  now,
  onChange,
}: {
  due: Fields;
  /** On the person's own clock. */
  now: ChecklistDue;
  onChange: (time: string) => void;
}) {
  const { t } = useT();
  const id = useId();
  const due = dueFromFields(date, time, now);
  const past = due?.time && `${due.date}T${due.time}` <= `${now.date}T${now.time}`;
  return (
    <>
      <label htmlFor={`${id}-time`}>
        <span>{t("checklist.time")}</span>
        <input
          id={`${id}-time`}
          type="time"
          value={time}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={`${id}-hint`}
          className="ck-field focus-ring"
        />
      </label>
      <p id={`${id}-hint`} className="ck-hint">
        {t(`checklist.time.${!time ? "silent" : past ? "past" : "rings"}`)}
      </p>
    </>
  );
}

/** Day and time, each the browser's own picker. */
export function DueFields({
  date,
  time,
  now,
  onChange,
}: Fields & { now: ChecklistDue; onChange: (next: Fields) => void }) {
  const { t } = useT();
  const id = useId();
  return (
    <fieldset className="ck-due">
      <legend className="sr-only">{t("checklist.due")}</legend>
      <label htmlFor={`${id}-date`}>
        <span>{t("checklist.date")}</span>
        <input
          id={`${id}-date`}
          type="date"
          value={date}
          onChange={(event) => onChange({ date: event.target.value, time })}
          className="ck-field focus-ring"
        />
      </label>
      <TimeField
        due={{ date, time }}
        now={now}
        onChange={(next) => onChange({ date, time: next })}
      />
    </fieldset>
  );
}
