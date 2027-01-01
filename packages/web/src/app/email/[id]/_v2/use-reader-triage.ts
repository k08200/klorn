"use client";

/**
 * Keyboard triage for the Mail v2 reader (productization plan §3, P5b): the
 * same registry as the list and the legacy reader, so the `?` sheet and the
 * palette describe this screen without a second key table. J / K walk the list
 * view the reader was opened from; 1–5 move the lane, which is refused with a
 * reason while the mail has no lane yet.
 */

import type { LiveTier, MailState } from "@klorn/contract";
import {
  type HotkeyHandler,
  LANE_HOTKEY_ORDER,
  laneHotkeyId,
  stateHotkeyId,
} from "../../../../lib/hotkeys";
import { useT } from "../../../../lib/i18n";
import { MAIL_STATES } from "../../../../lib/mail-state";
import { useHotkeys } from "../../../../lib/use-hotkeys";
import type { useLaneMove } from "../../use-lane-move";
import { focusReplyEntry } from "../use-detail-triage";

interface UseReaderTriageOptions {
  active: boolean;
  email: { id: string; subject: string | null } | null;
  /** The recorded lane; null while the mail is unsorted or the context is loading. */
  tier: LiveTier | null;
  /** An action is running, or the mail is demo data: nothing may be changed. */
  blockedReason: string | null;
  olderId: string | null;
  newerId: string | null;
  open: (emailId: string) => void;
  back: () => void;
  archive: () => void;
  /** Opens Forward; null when this mail cannot be forwarded (the key is then not mounted). */
  forward: (() => void) | null;
  laneMove: ReturnType<typeof useLaneMove>;
  /** FOUR_STATES_ENABLED: 1–4 move the mail to a state, and no key to a lane is mounted. */
  states?: { undo: (() => void) | null; move: (state: MailState) => void };
  /** The reader's own undo (after archive / delete), when its notice is up. */
  undoLastAction: (() => void) | null;
  /**
   * MAIL_V3 (mail.md §12 W5, chat-assistant.md §12 B4): `h` Later, `u` read
   * toggle and the palette's "Ask about this", each mounted only when passed.
   */
  extra?: {
    later?: () => void;
    toggleRead?: () => void;
    askAbout?: () => void;
  };
}

export function useReaderTriage(options: UseReaderTriageOptions): void {
  const { active, email, tier, laneMove, olderId, newerId } = options;
  const { t } = useT();

  const laneHandlers = Object.fromEntries(
    LANE_HOTKEY_ORDER.map((lane): [string, HotkeyHandler] => [
      laneHotkeyId(lane),
      {
        run: () => {
          if (email && tier && tier !== lane) laneMove.move({ ...email, tier }, lane);
        },
        disabledReason: () =>
          options.blockedReason ?? (tier ? null : t("keys.reason.notClassified")),
      },
    ]),
  );

  const { states } = options;
  const stateHandlers = Object.fromEntries(
    (states ? MAIL_STATES : []).map((state): [string, HotkeyHandler] => [
      stateHotkeyId(state),
      { run: () => states?.move(state), disabledReason: () => options.blockedReason },
    ]),
  );

  const mounted = active && email !== null;
  const { later, toggleRead, askAbout } = options.extra ?? {};
  const blocked = () => options.blockedReason;
  const extraHandlers: Record<string, HotkeyHandler> = {
    ...(later ? { "mail.later": { run: later, disabledReason: blocked } } : {}),
    ...(toggleRead ? { "mail.toggleRead": { run: toggleRead, disabledReason: blocked } } : {}),
    ...(askAbout ? { "assistant.askAbout": { run: askAbout } } : {}),
  };
  useHotkeys(
    "mail-detail",
    {
      "mail.next": {
        run: () => {
          if (olderId) options.open(olderId);
        },
        disabledReason: () => (olderId ? null : t("mailV2.reader.noNext")),
      },
      "mail.back": { run: options.back },
      "mail.done": { run: options.archive, disabledReason: () => options.blockedReason },
      "mail.reply": { run: focusReplyEntry },
      "mail.undo": {
        run: () => {
          if (options.states?.undo) options.states.undo();
          else if (laneMove.notice) void laneMove.undo();
          else options.undoLastAction?.();
        },
        disabledReason: () =>
          options.states?.undo || laneMove.notice || options.undoLastAction
            ? null
            : t("keys.reason.nothingToUndo"),
      },
      ...(states ? stateHandlers : laneHandlers),
      ...extraHandlers,
    },
    mounted,
  );
  useHotkeys(
    "mail-reader",
    {
      "mail.prev": {
        run: () => {
          if (newerId) options.open(newerId);
        },
        disabledReason: () => (newerId ? null : t("mailV2.reader.noPrev")),
      },
      ...(options.forward
        ? { "mail.forward": { run: options.forward, disabledReason: blocked } }
        : {}),
    },
    mounted,
  );
}
