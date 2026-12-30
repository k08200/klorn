"use client";

import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { LaneChip, useLaneName } from "@/components/ui/lane-chip";
import { useT } from "@/lib/i18n";
import { toLiveTier } from "@/lib/tiers";
import {
  looksLikeScam,
  type ReasonLine,
  reasonLines,
  type SenderAnswer,
  withSenderAnswer,
} from "./facts-result";
import { KLORN_MODEL_ID, shortModelName } from "./models";
import { CtaRow, InKlorn, WrongLane } from "./result-card";
import { SenderQuestion } from "./sender-question";
import type { SortedFacts } from "./use-classify";

function Reason({ line }: { line: ReasonLine }) {
  const { t } = useT();
  return (
    <li className="flex flex-col gap-1.5">
      <span className="text-role-body text-ink">{t(line.key, line.vars)}</span>
      {line.quote && (
        <figure className="border-l-2 border-hairline pl-3">
          <figcaption className="text-role-caption text-ink-3">
            {t(`playground.reason.quote.${line.quoteIn}`)}
          </figcaption>
          <blockquote className="break-words text-role-body text-ink-2">{line.quote}</blockquote>
        </figure>
      )}
    </li>
  );
}

/** The result of a sort decided from facts: the lane, then why in sentences. */
export const FactsCard = forwardRef<HTMLHeadingElement, { result: SortedFacts }>(function FactsCard(
  { result: sorted },
  headingRef,
) {
  const { t, locale } = useT();
  const laneName = useLaneName();
  const heading = useRef<HTMLHeadingElement>(null);
  useImperativeHandle(headingRef, () => heading.current as HTMLHeadingElement);
  const [answer, setAnswer] = useState<SenderAnswer>(null);
  const asked = looksLikeScam(sorted) ? null : sorted.ifSenderKnown;
  const result = withSenderAnswer(sorted, answer);
  const lane = toLiveTier(result.tier);
  const lines = reasonLines(result, locale);
  const scam = looksLikeScam(result);
  const seconds = result.seconds.toFixed(1);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <LaneChip tier={lane} />
        <span className="text-role-caption text-ink-3">
          {result.model
            ? t("playground.meta", { model: shortModelName(result.model), seconds })
            : t("playground.metaRule", { seconds })}
        </span>
      </div>
      <h2
        ref={heading}
        tabIndex={-1}
        className="text-role-title tracking-tight text-ink outline-none md:text-role-page"
      >
        {t(`playground.headline.${scam ? "scam" : lane}`)}
      </h2>
      {asked && (
        <SenderQuestion
          address={asked.address}
          answer={answer}
          onAnswer={(next) => {
            setAnswer(next);
            // The pressed button is gone: the result it changed takes the focus.
            heading.current?.focus();
          }}
        />
      )}
      {lines.length > 0 && (
        <div className="flex flex-col gap-3.5">
          <h3 className="text-role-caption font-semibold uppercase tracking-wide text-ink-3">
            {t("playground.why.heading", { lane: laneName(lane) })}
          </h3>
          <ul className="flex flex-col gap-3.5">
            {lines.map((line) => (
              <Reason key={`${line.key}-${line.quote ?? ""}`} line={line} />
            ))}
          </ul>
        </div>
      )}
      {result.model && shortModelName(result.model) !== KLORN_MODEL_ID && (
        <p className="text-role-caption text-ink-3">
          {t("playground.otherModel", {
            model: shortModelName(result.model),
            klorn: KLORN_MODEL_ID,
          })}
        </p>
      )}
      {result.incomplete && (
        <p className="text-role-body text-ink-2">{t("playground.incomplete")}</p>
      )}
      {result.timeZoneFallback && (
        <p className="text-role-caption text-ink-3">{t("playground.reason.utc")}</p>
      )}
      <InKlorn what={scam ? "scam" : lane} />
      <WrongLane key={`${result.tier}-${result.seconds}`} result={result} lane={lane} />
      <CtaRow />
    </div>
  );
});
