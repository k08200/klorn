"use client";

import type { MailState } from "@klorn/contract";
import { useT } from "../../lib/i18n";
import { MAIL_STATES, STATE_NAME_KEY } from "../../lib/mail-state";
import { StateGlyph } from "./state-glyph";

export function StateName({ state }: { state: MailState }) {
  const { t } = useT();
  return (
    <span className="inline-flex items-center gap-2 text-role-label font-semibold text-ink">
      <StateGlyph state={state} size={16} />
      {t(STATE_NAME_KEY[state])}
    </span>
  );
}

/** What each of the four states means, a line each: the first run and the playground. */
export function StateMeanings({ className = "" }: { className?: string }) {
  const { t } = useT();
  return (
    <dl className={`flex flex-col gap-3 ${className}`}>
      {MAIL_STATES.map((state) => (
        <div key={state} className="flex items-baseline gap-3">
          <dt className="w-28 shrink-0">
            <StateName state={state} />
          </dt>
          <dd className="text-role-body text-ink-2">{t(`state.means.${state}`)}</dd>
        </div>
      ))}
    </dl>
  );
}
