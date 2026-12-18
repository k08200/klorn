"use client";

/**
 * NL bar (calendar.md §6 CommandBar) — "Lunch with Mina Fri 12 at Cafe" →
 * Enter → `/api/calendar/parse-event` → the composer opens prefilled. The parse
 * runs once per Enter (it is a model call), never per keystroke, and a failed
 * or empty parse still opens the composer with the text as the title, so the
 * bar never dead-ends. Saving is always the composer's, i.e. the user's.
 * The voice button feeds the same path (it absorbs the old standalone Voice).
 */

import { forwardRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { captureClientError } from "../../lib/sentry";
import VoiceButton from "../voice-button";
import { type ParsedEvent, parseEventText } from "./calendar-v2-api";

export interface NlBarProps {
  onParsed: (text: string, parsed: ParsedEvent | null) => void;
}

export const NlBar = forwardRef<HTMLInputElement, NlBarProps>(function NlBar({ onParsed }, ref) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    let parsed: ParsedEvent | null = null;
    try {
      parsed = await parseEventText(trimmed.slice(0, 500));
    } catch (err) {
      captureClientError(err, { scope: "calendar.v2.parse" });
    }
    setBusy(false);
    setText("");
    onParsed(trimmed, parsed);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit(text);
      }}
      className="flex min-w-0 shrink-0 items-center gap-1"
    >
      <label htmlFor="calendar-nl-bar" className="sr-only">
        {t("calendar.v2.nl.label")}
      </label>
      <input
        id="calendar-nl-bar"
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t("calendar.v2.nl.placeholder")}
        maxLength={500}
        aria-busy={busy}
        className="focus-ring min-h-9 min-w-0 flex-1 rounded-control border border-hairline-control bg-surface-panel px-2.5 text-role-body text-ink pointer-coarse:min-h-11"
      />
      <VoiceButton
        onTranscript={(spoken) => void submit(spoken)}
        className="focus-ring inline-flex size-9 shrink-0 items-center justify-center rounded-control border border-hairline-control text-ink-2 hover:bg-hover pointer-coarse:size-11"
      />
      {busy && (
        <output className="sr-only" aria-live="polite">
          {t("calendar.voiceParsing")}
        </output>
      )}
    </form>
  );
});
