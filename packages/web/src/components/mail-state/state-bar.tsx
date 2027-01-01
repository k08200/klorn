"use client";

import type { MailState, MailStateCounts, MailStateView } from "@klorn/contract";
import { type KeyboardEvent, useRef } from "react";
import { useT } from "../../lib/i18n";
import { MAIL_STATES, STATE_NAME_KEY } from "../../lib/mail-state";
import { StateGlyph } from "./state-glyph";

/**
 * Mail's main filter: the four states in equal parts of one glass bar, each with the number
 * of its matters. What is done carries none. A number that is not known is left out, never 0.
 */
export function StateBar({
  value,
  counts,
  onChange,
}: {
  /** None is chosen in a search and in the views beside the four. */
  value: MailStateView | null;
  counts: MailStateCounts | null;
  onChange: (state: MailState) => void;
}) {
  const { t, locale } = useT();
  const bar = useRef<HTMLDivElement>(null);
  const number = new Intl.NumberFormat(locale);
  const chosen = MAIL_STATES.findIndex((state) => state === value);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? MAIL_STATES.length - 1
          : step && (Math.max(chosen, 0) + step + MAIL_STATES.length) % MAIL_STATES.length;
    if (to === undefined) return;
    event.preventDefault();
    onChange(MAIL_STATES[to]);
    bar.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };

  return (
    <div
      ref={bar}
      role="radiogroup"
      aria-label={t("state.bar")}
      className="ms-bar"
      data-chosen={chosen < 0 ? undefined : chosen}
      onKeyDown={onKeyDown}
    >
      {MAIL_STATES.map((state, index) => {
        const count = state === "done" ? null : (counts?.[state] ?? null);
        return (
          // biome-ignore lint/a11y/useSemanticElements: a radio group by the ARIA pattern, drawn as one bar
          <button
            key={state}
            type="button"
            role="radio"
            aria-checked={index === chosen}
            tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
            onClick={() => onChange(state)}
            className="focus-ring"
          >
            {count !== null && <span className="ms-bar-number">{number.format(count)}</span>}
            <span className="ms-bar-word">
              <StateGlyph state={state} />
              {t(STATE_NAME_KEY[state])}
            </span>
          </button>
        );
      })}
    </div>
  );
}
