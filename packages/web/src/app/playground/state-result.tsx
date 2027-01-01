"use client";

/**
 * The playground by the four states: whose turn the mail is, why, and whether the phone
 * would ring. Shown when the server shows everyone the states (page.tsx).
 */

import type { MailState } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { forwardRef, useEffect, useState } from "react";
import { StateGlyph } from "@/components/mail-state/state-glyph";
import { StateMeanings } from "@/components/mail-state/state-meanings";
import Button from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { MAIL_STATES, STATE_NAME_KEY } from "@/lib/mail-state";
import { setPublicStateWords } from "@/lib/state-words";
import { shortModelName } from "./models";
import { CtaRow } from "./result-card";
import { type SortedState, sendStateFeedback } from "./use-classify";

/** True when the server shows everyone the four states; the words of the page follow it. */
export function usePublicStates(): boolean {
  const { data } = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: () => apiFetch<{ fourStates?: true }>("/api/auth/providers"),
    staleTime: 5 * 60_000,
  });
  const on = data?.fourStates === true;
  useEffect(() => setPublicStateWords(on), [on]);
  return on;
}

/** First visit: what each state means, before any result exists. */
export function StateLegend() {
  const { t } = useT();
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-role-title tracking-tight text-ink">{t("playground.legend.title")}</h2>
        <p className="mt-2 text-role-body text-ink-soft">{t("playground.legend.sub")}</p>
      </div>
      <StateMeanings />
    </div>
  );
}

function Wrong({ result }: { result: SortedState }) {
  const { t } = useT();
  const [step, setStep] = useState<"ask" | "sending" | "sent" | "failed">("ask");
  if (step === "sent") {
    return (
      <p role="status" className="text-role-label text-ink-soft">
        {t("state.try.thanks")}
      </p>
    );
  }
  const pick = async (state: MailState) => {
    setStep("sending");
    setStep((await sendStateFeedback(result, state)) ? "sent" : "failed");
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="text-role-label text-ink-soft">{t("state.try.wrong")}</span>
      <div className="flex flex-wrap gap-2">
        {MAIL_STATES.filter((state) => state !== result.state).map((state) => (
          <Button
            key={state}
            variant="chip"
            disabled={step === "sending"}
            onClick={() => void pick(state)}
            className="max-md:after:-inset-y-2"
          >
            {t(STATE_NAME_KEY[state])}
          </Button>
        ))}
      </div>
      {step === "failed" && (
        <p role="alert" className="text-role-caption text-state-danger-ink">
          {t("playground.wrong.error")}
        </p>
      )}
    </div>
  );
}

export const StateResult = forwardRef<HTMLHeadingElement, { result: SortedState }>(
  function StateResult({ result }, headingRef) {
    const { t } = useT();
    return (
      <div className="flex flex-col gap-5">
        <p className="text-right text-role-caption text-ink-mid">
          {t("playground.meta", {
            model: shortModelName(result.model),
            seconds: result.seconds.toFixed(1),
          })}
        </p>
        <div>
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="flex items-center gap-2.5 text-role-page tracking-tight text-ink outline-none"
          >
            <StateGlyph state={result.state} size={24} />
            {t(STATE_NAME_KEY[result.state])}
          </h2>
          {result.why && <p className="mt-2 text-role-body text-ink">{result.why}</p>}
          <p className="mt-2 text-role-body text-ink-soft">
            {t(result.rings ? "state.try.rings" : "state.try.quiet")}
          </p>
        </div>
        <Wrong key={`${result.state}-${result.seconds}`} result={result} />
        <CtaRow />
      </div>
    );
  },
);
