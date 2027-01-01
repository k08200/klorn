"use client";

/**
 * Keyboard triage for the mail list (productization plan §3, P4): the cursor
 * (j / k), range selection (x, Shift+j / k) and the handlers this screen mounts
 * in the hotkey registry. It owns no mail action itself — archive, lane move,
 * undo, compose and search are the page's existing entry points, passed in.
 */

import type { EmailListItem, LiveTier, MailState } from "@klorn/contract";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import {
  type HotkeyHandler,
  LANE_HOTKEY_ORDER,
  laneHotkeyId,
  stateHotkeyId,
} from "../../lib/hotkeys";
import { useT } from "../../lib/i18n";
import { MAIL_STATES } from "../../lib/mail-state";
import { useHotkeys } from "../../lib/use-hotkeys";

interface UseListTriageOptions {
  active: boolean;
  /** The rows on screen, in order. Empty in the threads view. */
  emails: readonly EmailListItem[];
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>;
  open: (email: EmailListItem, intent?: "reply") => void;
  archive: (email: EmailListItem) => void;
  /** null when archive is available, otherwise why not. */
  archiveBlockedReason: (email: EmailListItem) => string | null;
  /** null when lanes can be changed, otherwise why not (demo data). */
  laneBlockedReason: () => string | null;
  /** Absent: no key moves a mail to a lane (FOUR_STATES_ENABLED). */
  moveLane?: (email: EmailListItem, tier: LiveTier) => void;
  /** FOUR_STATES_ENABLED: 1–4 move the mail to a state. */
  moveState?: (email: EmailListItem, state: MailState) => void;
  undo: () => void;
  canUndo: boolean;
  /** The action to undo is still running: Z says so instead of "nothing to undo". */
  undoBusy?: boolean;
  compose: () => void;
  focusSearch: () => void;
  /**
   * MAIL_V3 keys (mail.md §12 W5, platform §6.2), each mounted only when
   * passed: `h` Later, `u` read toggle, `#` / Delete, `!` spam, `[` / `]`
   * lane filter, and the palette's "Ask about this". Absent = the key does
   * not exist here (the `?` sheet and the palette never list it).
   */
  extra?: ListTriageExtra;
}

export interface ListTriageExtra {
  later?: (email: EmailListItem) => void;
  setRead?: (email: EmailListItem, isRead: boolean) => void;
  deleteMail?: (email: EmailListItem) => void;
  spam?: (email: EmailListItem) => void;
  askAbout?: (email: EmailListItem) => void;
  cycleLane?: (direction: 1 | -1) => void;
}

/** Marks the desktop row the cursor is on; used to scroll it into view. */
export const TRIAGE_ROW_ATTR = "data-triage-row";

export function useListTriage(options: UseListTriageOptions): {
  cursorId: string | null;
  /** Put the cursor on a row (Mail v2: the mail the reader was just on). */
  setCursor: (id: string | null) => void;
} {
  const { active, emails, setSelectedIds } = options;
  const { t } = useT();
  const [cursorId, setCursorId] = useState<string | null>(null);
  // Where the cursor was, so it can stay put when its row leaves the list.
  const lastIndex = useRef(0);

  const index = cursorId ? emails.findIndex((email) => email.id === cursorId) : -1;
  const current = index >= 0 ? emails[index] : null;

  useEffect(() => {
    if (index >= 0) lastIndex.current = index;
  }, [index]);

  // The cursor's row was archived or filtered away: move to the row that took
  // its place rather than dropping the user back to the top.
  useEffect(() => {
    if (!active || cursorId === null || index >= 0) return;
    const fallback = emails[Math.min(lastIndex.current, emails.length - 1)];
    setCursorId(fallback?.id ?? null);
  }, [active, cursorId, index, emails]);

  useEffect(() => {
    if (!active || !cursorId) return;
    const row = document.querySelector(`[${TRIAGE_ROW_ATTR}="${CSS.escape(cursorId)}"]`);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [active, cursorId]);

  const step = (delta: 1 | -1, extend: boolean) => {
    if (emails.length === 0) return;
    const from = index;
    const to = from < 0 ? 0 : Math.max(0, Math.min(emails.length - 1, from + delta));
    const target = emails[to];
    setCursorId(target.id);
    if (!extend) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (from >= 0) next.add(emails[from].id);
      next.add(target.id);
      return next;
    });
  };

  const noCursor = () => (current ? null : t("keys.reason.noSelection"));
  const onCurrent = (run: (email: EmailListItem) => void): HotkeyHandler => ({
    run: () => {
      if (current) run(current);
    },
    disabledReason: noCursor,
  });

  const { moveLane } = options;
  const laneHandlers = Object.fromEntries(
    (moveLane ? LANE_HOTKEY_ORDER : []).map((lane): [string, HotkeyHandler] => [
      laneHotkeyId(lane),
      {
        run: () => {
          if (current && current.tier !== lane) moveLane?.(current, lane);
        },
        disabledReason: () =>
          noCursor() ??
          options.laneBlockedReason() ??
          (current?.tier ? null : t("keys.reason.notClassified")),
      },
    ]),
  );

  const { moveState } = options;
  const stateHandlers = Object.fromEntries(
    (moveState ? MAIL_STATES : []).map((state): [string, HotkeyHandler] => [
      stateHotkeyId(state),
      onCurrent((email) => {
        if (email.mailState?.state !== state) moveState?.(email, state);
      }),
    ]),
  );

  const extra = options.extra ?? {};
  // Changing mail needs the same rule as Done: demo data and a running action refuse.
  const onCurrentChange = (run: (email: EmailListItem) => void): HotkeyHandler => ({
    run: () => {
      if (current) run(current);
    },
    disabledReason: () => noCursor() ?? (current ? options.archiveBlockedReason(current) : null),
  });
  const { later, setRead, deleteMail, spam, askAbout, cycleLane } = extra;
  const extraHandlers: Record<string, HotkeyHandler> = {
    ...(later ? { "mail.later": onCurrentChange(later) } : {}),
    ...(setRead
      ? { "mail.toggleRead": onCurrentChange((email) => setRead(email, !email.isRead)) }
      : {}),
    ...(deleteMail ? { "mail.delete": onCurrentChange(deleteMail) } : {}),
    ...(spam ? { "mail.spam": onCurrentChange(spam) } : {}),
    ...(askAbout ? { "assistant.askAbout": onCurrent(askAbout) } : {}),
    ...(cycleLane
      ? {
          "lane.filter.prev": { run: () => cycleLane(-1) },
          "lane.filter.next": { run: () => cycleLane(1) },
        }
      : {}),
  };

  useHotkeys(
    "mail-list",
    {
      "mail.next": { run: () => step(1, false) },
      "mail.prev": { run: () => step(-1, false) },
      "select.extendDown": { run: () => step(1, true) },
      "select.extendUp": { run: () => step(-1, true) },
      "select.toggle": onCurrent((email) =>
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(email.id)) next.delete(email.id);
          else next.add(email.id);
          return next;
        }),
      ),
      "mail.open": onCurrent((email) => options.open(email)),
      "mail.reply": onCurrent((email) => options.open(email, "reply")),
      "mail.done": {
        run: () => {
          if (current) options.archive(current);
        },
        disabledReason: () =>
          noCursor() ?? (current ? options.archiveBlockedReason(current) : null),
      },
      "mail.back": {
        run: () => {
          setSelectedIds(new Set());
          setCursorId(null);
        },
      },
      "mail.undo": {
        run: options.undo,
        disabledReason: () => {
          if (options.canUndo) return null;
          return t(options.undoBusy ? "keys.reason.busy" : "keys.reason.nothingToUndo");
        },
      },
      "mail.compose": { run: options.compose },
      "mail.search": { run: options.focusSearch },
      ...laneHandlers,
      ...stateHandlers,
      ...extraHandlers,
    },
    active,
  );

  return { cursorId: active ? cursorId : null, setCursor: setCursorId };
}
