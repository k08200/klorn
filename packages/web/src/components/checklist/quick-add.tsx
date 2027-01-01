"use client";

import type { ChecklistDue } from "@klorn/contract";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { addDays, type ChecklistView, dueFromFields } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import { TimeField } from "./due-fields";
import type { Checklist } from "./use-checklist";

const TITLE_MAX = 300;
const NONE = { date: "", time: "" };

/** One line, Enter, done. The day is asked while it is in use, the time once there is a day. */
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
  const id = useId();
  const [title, setTitle] = useState("");
  // On Today a new item is for today, so that it stays in sight.
  const start = view === "today" ? { date: now.date, time: "" } : NONE;
  const [due, setDue] = useState(start);
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Left empty, it folds again: after the click or the Tab that left it, not on blur,
  // or the button being pressed below would move away under the finger.
  const empty = !title.trim();
  useEffect(() => {
    if (!open || !empty) return;
    const left = (event: Event) => {
      const form = formRef.current;
      if (!form) return;
      // The path, not the target: a button that was pressed may be gone by now.
      const inside =
        event.type === "click"
          ? event.composedPath().includes(form)
          : form.contains(document.activeElement);
      if (!inside) setOpen(false);
    };
    document.addEventListener("click", left);
    document.addEventListener("keyup", left);
    return () => {
      document.removeEventListener("click", left);
      document.removeEventListener("keyup", left);
    };
  }, [open, empty]);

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
    setPicking(false);
    inputRef.current?.focus();
  };
  const tomorrow = addDays(now.date, 1);
  const day = (label: string, date: string) => (
    <button
      type="button"
      aria-pressed={!picking && due.date === date}
      onClick={() => {
        setPicking(false);
        setDue(!picking && due.date === date ? NONE : { ...due, date });
      }}
      className="ck-chip focus-ring"
    >
      {label}
    </button>
  );

  return (
    <form
      ref={formRef}
      onSubmit={(event) => void submit(event)}
      onFocus={() => setOpen(true)}
      className="ck-add"
    >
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
        {open && (
          <button type="submit" aria-disabled={busy} className="ck-btn ck-primary focus-ring">
            {t("checklist.add")}
          </button>
        )}
      </div>
      {open && (
        <fieldset className="ck-add-when">
          <legend className="sr-only">{t("checklist.due")}</legend>
          {day(t("checklist.today"), now.date)}
          {day(t("checklist.tomorrow"), tomorrow)}
          {picking ? (
            <input
              id={`${id}-date`}
              // biome-ignore lint/a11y/noAutofocus: it takes the place of the button just pressed
              autoFocus
              type="date"
              value={due.date}
              onChange={(event) =>
                setDue({ date: event.target.value, time: event.target.value ? due.time : "" })
              }
              aria-label={t("checklist.date")}
              className="ck-field focus-ring"
            />
          ) : (
            <button
              type="button"
              aria-pressed={false}
              onClick={() => setPicking(true)}
              className="ck-chip focus-ring"
            >
              {t("checklist.date.pick")}
            </button>
          )}
          {due.date && (
            <TimeField due={due} now={now} onChange={(time) => setDue({ ...due, time })} />
          )}
        </fieldset>
      )}
    </form>
  );
}
