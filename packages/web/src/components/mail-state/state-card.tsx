"use client";

import type { MailState, MailStateInfo } from "@klorn/contract";
import { useId } from "react";
import { useT } from "../../lib/i18n";
import { dueWords, lateWords, MAIL_STATES, STATE_NAME_KEY, type Words } from "../../lib/mail-state";
import type { Clock } from "../../lib/people-home";
import { Icon, Icons } from "../icons";
import Button from "../ui/button";
import { Menu } from "../ui/menu";
import { useStateItems } from "./matter-actions";
import { StateGlyph } from "./state-glyph";

/**
 * Where the open mail's matter stands: the state (a button that moves it), by when, why in
 * one sentence, and the mail's own words that say so. A warning comes before all of it.
 */
export function StateCard({
  info,
  clock,
  blockedReason,
  onMove,
  onNotThis,
}: {
  info: MailStateInfo;
  clock: Clock;
  /** Why it cannot be moved (demo mail); null when it can. */
  blockedReason: string | null;
  onMove: (state: MailState) => void;
  /** Takes back what earlier moves did to this mail. */
  onNotThis: () => void;
}) {
  const { t, locale } = useT();
  const stateItems = useStateItems();
  const headingId = useId();
  const say = (words: Words) => t(words.key, words.vars);
  const late = info.state === "mine" ? lateWords(info, clock) : null;
  const due = info.state === "mine" ? dueWords(info, locale, clock) : null;
  const section = stateItems(info.state, onMove);
  return (
    <section aria-labelledby={headingId} className="ms-card" data-testid="state-card">
      <h2 id={headingId} className="sr-only">
        {t("state.card")}
      </h2>
      {info.caution && (
        <p className="ms-card-caution">
          <Icon icon={Icons.warning} size={20} />
          <span>{info.why ?? t("state.caution")}</span>
        </p>
      )}
      <div className="ms-card-top">
        <Menu
          label={t("state.card.move", { state: t(STATE_NAME_KEY[info.state]) })}
          variant="secondary"
          sections={[
            {
              ...section,
              heading: blockedReason ?? section.heading,
              items: section.items.map((item) => ({ ...item, disabled: blockedReason !== null })),
            },
          ]}
        >
          <span className="ms-card-state">
            {info.state !== "unsorted" && <StateGlyph state={info.state} size={16} />}
            {t(STATE_NAME_KEY[info.state])}
          </span>
        </Menu>
        {info.missed && <b className="ms-card-due">{t("state.missed")}</b>}
        {(late || due) && (
          <span className="ms-card-due">
            {late ? <b className="ms-late">{say(late)}</b> : due && say(due)}
          </span>
        )}
      </div>
      {info.why && !info.caution && <p className="ms-card-why">{info.why}</p>}
      {info.learned && blockedReason === null && (
        <Button variant="secondary" onClick={onNotThis} className="mt-3 min-h-11">
          {t("state.learned.notThis")}
        </Button>
      )}
      {info.quote && (
        <figure className="ms-card-quote">
          <blockquote>{info.quote}</blockquote>
          <figcaption>{t("state.card.fromMail")}</figcaption>
        </figure>
      )}
      {info.ask && (
        <fieldset className="ms-card-ask" disabled={blockedReason !== null}>
          <legend>{t("state.ask")}</legend>
          {MAIL_STATES.map((state) => (
            <Button
              key={state}
              variant="secondary"
              onClick={() => onMove(state)}
              className="min-h-11"
            >
              <StateGlyph state={state} size={16} />
              {t(STATE_NAME_KEY[state])}
            </Button>
          ))}
        </fieldset>
      )}
    </section>
  );
}
