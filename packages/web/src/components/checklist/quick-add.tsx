"use client";

import type { ChecklistDue } from "@klorn/contract";
import { type FormEvent, useRef, useState } from "react";
import { addDays, type ChecklistView, dueFromFields } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import { DueFields } from "./due-fields";
import type { Checklist } from "./use-checklist";

const TITLE_MAX = 300;
const NONE = { date: "", time: "" };

/** One line, Enter, done. The day and the time are there for who wants them. */
export function QuickAdd({
  view,
  now,
  add,
}: {
  view: ChecklistView;
  /** On the person's own clock. */
  now: ChecklistDue;
  add: Checklist["add"];
}) {
  const { t } = useT();
  const [title, setTitle] = useState("");
  // On Today a new item is for today, so that it stays in sight.
  const start = view === "today" ? { date: now.date, time: "" } : NONE;
  const [due, setDue] = useState(start);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (!text) {
      inputRef.current?.focus();
      return;
    }
    if (busy) return;
    setBusy(true);
    const added = await add({
      title: text,
      due: dueFromFields(due.date, due.time, now),
      ...(view === "work" ? { area: "work" as const } : {}),
    });
    setBusy(false);
    if (!added) return;
    setTitle("");
    setDue(start);
    inputRef.current?.focus();
  };
  const day = (label: string, date: string) => (
    <button
      type="button"
      aria-pressed={due.date === date}
      onClick={() => setDue({ ...due, date: due.date === date ? "" : date })}
      className="ck-btn focus-ring"
    >
      {label}
    </button>
  );

  return (
    <form onSubmit={(event) => void submit(event)} className="ck-add">
      <div className="ck-add-line">
        <input
          ref={inputRef}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={TITLE_MAX}
          enterKeyHint="done"
          autoComplete="off"
          aria-label={t("checklist.add.label")}
          placeholder={t("checklist.add.label")}
          className="ck-field ck-add-title focus-ring"
        />
        <button type="submit" aria-disabled={busy} className="ck-btn ck-primary focus-ring">
          {t("checklist.add")}
        </button>
      </div>
      <div className="ck-add-when">
        {day(t("checklist.today"), now.date)}
        {day(t("checklist.tomorrow"), addDays(now.date, 1))}
        <DueFields date={due.date} time={due.time} now={now} onChange={setDue} />
      </div>
    </form>
  );
}
