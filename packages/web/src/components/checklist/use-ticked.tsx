"use client";

import type { ChecklistItem, ChecklistState } from "@klorn/contract";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import type { Checklist } from "./use-checklist";

const SHOWN_MS = 10_000;

/**
 * Changing an item's state, with a notice that says what happened and takes it back.
 * The item has moved to another group (or off Home), so the focus goes to the notice.
 */
export function useTicked(change: Checklist["change"]): {
  setState: (item: ChecklistItem, state: ChecklistState) => void;
  notice: ReactNode;
} {
  const { t } = useT();
  const [last, setLast] = useState<{ item: ChecklistItem; state: ChecklistState } | null>(null);
  const [held, setHeld] = useState(false);
  const undoRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (last) undoRef.current?.focus({ preventScroll: true });
  }, [last]);
  // Not while it is being read or has the focus (WCAG 2.2.1).
  useEffect(() => {
    if (!last || held) return;
    const timer = window.setTimeout(() => setLast(null), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [last, held]);

  const setState = (item: ChecklistItem, state: ChecklistState) => {
    setLast({ item, state });
    void change(item, { state }).then((ok) => {
      if (!ok) setLast(null);
    });
  };
  const undo = () => {
    if (!last) return;
    const { item, state } = last;
    setLast(null);
    void change({ ...item, state }, { state: item.state });
    document.getElementById("ck-heading")?.focus({ preventScroll: true });
  };
  const notice = last && (
    <div
      className="ck-notice"
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      <p role="status">{t(`checklist.said.${last.state}`, { title: last.item.title })}</p>
      <button ref={undoRef} type="button" onClick={undo} className="ck-btn focus-ring">
        {t("checklist.undo")}
      </button>
    </div>
  );
  return { setState, notice };
}
