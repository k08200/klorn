"use client";

import type { ChecklistItem, ChecklistState } from "@klorn/contract";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import type { Checklist } from "./use-checklist";

const STAYS_MS = 5_000;
const AGAIN_MS = 1_000;
const LEAVES_MS = 200;

const rowOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-ck-row="${CSS.escape(id)}"]`);

export interface Ticked {
  setState: (item: ChecklistItem, state: ChecklistState) => void;
  /** Takes the tick back: the item is what it was, also when that was Doing. */
  undo: (item: ChecklistItem) => void;
  /** The items as they stand on screen: a ticked one keeps its place for a moment. */
  inPlace: (items: readonly ChecklistItem[]) => ChecklistItem[];
  /** Ticked a moment ago: "stays" with its Undo, then "leaves". */
  phase: (item: ChecklistItem) => "stays" | "leaves" | undefined;
  /** What happened, for a screen reader. Always in the page, so that it is read. */
  said: ReactNode;
}

/**
 * Changing an item's state. A ticked item stays where it is for five seconds, with a
 * line through it and Undo beside it, then goes to Done. Not while it is pointed at or
 * holds the keyboard's focus (WCAG 2.2.1).
 */
export function useTicked(change: Checklist["change"]): Ticked {
  const { t } = useT();
  const [ticked, setTicked] = useState<Record<string, { was: ChecklistItem; leaves?: true }>>({});
  const [words, setWords] = useState("");
  const timers = useRef(new Map<string, number>());
  const moved = useRef<string | null>(null);

  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running.values()) window.clearTimeout(timer);
    };
  }, []);
  // An item that went to another group took the focus with it: give it back.
  useEffect(() => {
    if (!moved.current || document.activeElement !== document.body) return;
    rowOf(moved.current)?.focus({ preventScroll: true });
    moved.current = null;
  });

  const wait = (id: string, ms: number, then: () => void) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.set(id, window.setTimeout(then, ms));
  };
  const drop = (id: string) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setTicked(({ [id]: _, ...rest }) => rest);
  };
  const leave = (id: string) => {
    const row = rowOf(id);
    if (row?.matches(":hover, :focus-visible") || row?.querySelector(":focus-visible")) {
      wait(id, AGAIN_MS, () => leave(id));
      return;
    }
    setTicked((all) => (all[id] ? { ...all, [id]: { ...all[id], leaves: true } } : all));
    wait(id, LEAVES_MS, () => drop(id));
  };

  const setState = (item: ChecklistItem, state: ChecklistState) => {
    setWords(t(`checklist.said.${state}`, { title: item.title }));
    if (state === "done") {
      setTicked((all) => ({ ...all, [item.id]: { was: item } }));
      wait(item.id, STAYS_MS, () => leave(item.id));
    } else {
      moved.current = item.id;
      drop(item.id);
    }
    void change(item, { state }).then((ok) => {
      if (ok) return;
      setWords("");
      drop(item.id);
    });
  };
  const undo = (item: ChecklistItem) => {
    const was = ticked[item.id]?.was.state ?? "todo";
    setState(item, was);
    rowOf(item.id)?.querySelector("input")?.focus({ preventScroll: true });
  };

  return {
    setState,
    undo,
    inPlace: (items) => items.map((item) => ticked[item.id]?.was ?? item),
    phase: (item) => {
      const one = ticked[item.id];
      return one && (one.leaves ? "leaves" : "stays");
    },
    said: (
      <p role="status" className="sr-only">
        {words}
      </p>
    ),
  };
}
