"use client";

import type { ChecklistDue, ChecklistItem } from "@klorn/contract";
import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { senderName } from "../../lib/chat-citations";
import { dueFromFields, dueHead, dueWords, onClock, timeWords } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";
import { Menu } from "../ui/menu";
import { DueFields } from "./due-fields";
import type { Checklist } from "./use-checklist";
import type { Ticked } from "./use-ticked";

export interface RowContext {
  today: string;
  timeZone: string;
}

const mailHref = (id: string) => `/email/${encodeURIComponent(id)}?markRead=false&queue=all`;

/** The box that ticks an item off, and puts it back. */
export function Tick({
  item,
  onTick,
}: {
  item: ChecklistItem;
  onTick: (item: ChecklistItem) => void;
}) {
  const { t } = useT();
  return (
    // The whole 44px square is the target; the input is the browser's own checkbox.
    <label className="ck-tick">
      <input
        type="checkbox"
        checked={item.state === "done"}
        onChange={() => onTick(item)}
        aria-label={t("checklist.tick.label", { title: item.title })}
        className="sr-only"
      />
      <span aria-hidden="true" className="ck-box" data-state={item.state}>
        {item.state === "done" && <Icon icon={Icons.check} size={16} />}
      </span>
    </label>
  );
}

/** When it is due: late in red and in words, never by colour alone. */
export function DueLine({ item, today }: { item: ChecklistItem; today: string }) {
  const { t, locale } = useT();
  if (!item.due) return null;
  return item.overdue ? (
    <span className="ck-late">
      {t("checklist.overdue", { when: dueWords(item.due, today, locale) })}
    </span>
  ) : (
    <span>{dueHead(item.due, today, locale)}</span>
  );
}

/** Where it came from: the mail's sender, the person it was promised to, or its area. */
function WhereLine({ item }: { item: ChecklistItem }) {
  const { t } = useT();
  if (item.promise?.to) return <span>{t("checklist.promise.to", { name: item.promise.to })}</span>;
  if (item.mail) return <span>{senderName(item.mail.from)}</span>;
  return <span>{t(`checklist.area.${item.area}`)}</span>;
}

/** Beside an item ticked a moment ago. */
export function Undo({ titleId, onUndo }: { titleId: string; onUndo: () => void }) {
  const { t } = useT();
  return (
    <button
      type="button"
      onClick={onUndo}
      aria-describedby={titleId}
      className="ck-text focus-ring"
    >
      {t("checklist.undo")}
    </button>
  );
}

/** When it rings. */
function RingLine({ item, today, timeZone }: { item: ChecklistItem } & RowContext) {
  const { t, locale } = useT();
  if (!item.remindAt) return null;
  if (item.quietUntil) {
    return <span>{t("checklist.rings.quiet", { time: timeWords(item.quietUntil, locale) })}</span>;
  }
  const at = onClock(item.remindAt, timeZone);
  const own = item.due?.date === at.date && item.due.time === at.time;
  return (
    <span className="ck-rings">
      <Icon icon={Icons.notifications} size={16} />
      {own ? t("checklist.rings.own") : t("checklist.rings", { when: dueWords(at, today, locale) })}
    </span>
  );
}

function EditForm({
  item,
  onSave,
  onClose,
  now,
}: {
  item: ChecklistItem;
  now: ChecklistDue;
  onSave: (patch: { title: string; due: ChecklistDue | null }) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState({ date: item.due?.date ?? "", time: item.due?.time ?? "" });
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (!text) {
      inputRef.current?.focus();
      return;
    }
    onSave({ title: text, due: dueFromFields(due.date, due.time, now) });
  };
  return (
    <form
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      className="ck-edit"
      aria-label={t("checklist.edit.label", { title: item.title })}
    >
      <input
        ref={inputRef}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={300}
        aria-label={t("checklist.title")}
        className="ck-field focus-ring"
      />
      <DueFields date={due.date} time={due.time} now={now} onChange={setDue} />
      <div className="ck-do">
        <button type="submit" className="ck-btn ck-primary focus-ring">
          {t("common.save")}
        </button>
        <button type="button" onClick={onClose} className="ck-btn focus-ring">
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}

interface ChecklistRowProps extends RowContext {
  item: ChecklistItem;
  /** Its details are shown: under it, or at the right on a wide window. */
  open: boolean;
  onOpen: () => void;
  /** Opened from its notification: brought into view, with the focus. */
  called: boolean;
  /** Klorn's guess that it is done is asked here (one row at a time). */
  asks: boolean;
  list: Pick<Checklist, "change" | "later">;
  ticked: Ticked;
  onDelete: (item: ChecklistItem) => void;
}

export function ChecklistRow({
  item,
  open,
  onOpen,
  called,
  asks,
  list,
  ticked,
  onDelete,
  today,
  timeZone,
}: ChecklistRowProps) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const titleId = `ck-${item.id}`;
  useEffect(() => {
    if (!called) return;
    rowRef.current?.scrollIntoView({ block: "center" });
    rowRef.current?.focus({ preventScroll: true });
  }, [called]);

  const todo = item.state !== "done";
  const phase = ticked.phase(item);
  const now = () => onClock(new Date().toISOString(), timeZone);
  const close = () => {
    setEditing(false);
    rowRef.current?.focus({ preventScroll: true });
  };
  const other = item.area === "work" ? "personal" : "work";
  const laterItems = (["hour", "tomorrow"] as const).map((id) => ({
    id,
    label: t(`checklist.later.${id}`),
    onSelect: () => void list.later(item, id),
  }));

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      data-testid="checklist-item"
      data-ck-row={item.id}
      data-state={item.state}
      data-phase={phase}
      data-open={(open && !editing) || undefined}
      className="ck-row"
    >
      <Tick
        item={item}
        onTick={(one) => (phase ? ticked.undo(one) : ticked.setState(one, todo ? "done" : "todo"))}
      />
      {editing ? (
        <EditForm
          item={item}
          now={now()}
          onClose={close}
          onSave={(patch) => {
            close();
            void list.change(item, patch);
          }}
        />
      ) : (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={onOpen}
            className="ck-what ck-what-open focus-ring"
          >
            <span id={titleId} className="ck-title">
              {item.title}
            </span>
            <span className="ck-meta">
              <DueLine item={item} today={today} />
              <WhereLine item={item} />
            </span>
          </button>
          <div className="ck-side">
            {phase && <Undo titleId={titleId} onUndo={() => ticked.undo(item)} />}
            {todo && (
              <button
                type="button"
                onClick={() => ticked.setState(item, item.state === "doing" ? "todo" : "doing")}
                aria-describedby={titleId}
                className="ck-text focus-ring"
              >
                {t(item.state === "doing" ? "checklist.stop" : "checklist.start")}
              </button>
            )}
            <Menu
              label={t("checklist.more.label", { title: item.title })}
              variant="icon"
              align="end"
              tall
              sections={[
                ...(todo ? [{ id: "later", items: laterItems }] : []),
                {
                  id: "change",
                  items: [
                    { id: "edit", label: t("checklist.edit"), onSelect: () => setEditing(true) },
                    {
                      id: "area",
                      label: t(`checklist.move.${other}`),
                      onSelect: () => void list.change(item, { area: other }),
                    },
                    {
                      id: "delete",
                      label: t("common.delete"),
                      destructive: true,
                      onSelect: () => onDelete(item),
                    },
                  ],
                },
              ]}
            >
              <Icon icon={Icons.more} size={20} />
            </Menu>
          </div>
          {asks && todo && (
            <div className="ck-ask">
              <p>{t("checklist.ask")}</p>
              <button
                type="button"
                onClick={() => ticked.setState(item, "done")}
                aria-describedby={titleId}
                className="ck-text focus-ring"
              >
                {t("checklist.ask.yes")}
              </button>
              <button
                type="button"
                onClick={() => void list.change(item, { notYet: true })}
                aria-describedby={titleId}
                className="ck-text focus-ring"
              >
                {t("checklist.ask.no")}
              </button>
            </div>
          )}
          {open && (
            <section aria-labelledby={titleId} className="ck-detail">
              {/* Beside the list it stands alone; under its row the title is just above. */}
              <p aria-hidden="true" className="ck-title ck-detail-title">
                {item.title}
              </p>
              <p className="ck-meta">
                {/* Not twice: with nobody behind it, its row says the area. */}
                {(item.mail || item.promise?.to) && <span>{t(`checklist.area.${item.area}`)}</span>}
                {item.promise && !item.promise.to && <span>{t("checklist.promise")}</span>}
                <RingLine item={item} today={today} timeZone={timeZone} />
              </p>
              {item.mail && (
                <Link href={mailHref(item.mail.id)} className="ck-mail focus-ring">
                  <Icon icon={Icons.mail} size={16} />
                  <span>{t("checklist.mail.open", { subject: item.mail.subject })}</span>
                </Link>
              )}
              {todo && (
                <div className="ck-do">
                  <button
                    type="button"
                    onClick={() => ticked.setState(item, "done")}
                    aria-describedby={titleId}
                    className="ck-btn ck-primary focus-ring"
                  >
                    {t("checklist.done")}
                  </button>
                  {laterItems.map((later) => (
                    <button
                      key={later.id}
                      type="button"
                      onClick={later.onSelect}
                      aria-describedby={titleId}
                      className="ck-btn focus-ring"
                    >
                      {later.label}
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </li>
  );
}
