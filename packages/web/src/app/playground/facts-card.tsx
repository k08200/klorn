"use client";

import { forwardRef } from "react";
import { LaneChip, useLaneName } from "@/components/ui/lane-chip";
import { useT } from "@/lib/i18n";
import { toLiveTier } from "@/lib/tiers";
import { looksLikeScam, type ReasonLine, reasonLines } from "./facts-result";
import { shortModelName } from "./models";
import { CtaRow, InKlorn, WrongLane } from "./result-card";
import type { SortedFacts } from "./use-classify";

function Reason({ line }: { line: ReasonLine }) {
  const { t } = useT();
  return (
    <li className="flex flex-col gap-1.5">
      <span className="text-role-body text-ink">{t(line.key, line.vars)}</span>
      {line.quote && (
        <figure className="border-l-2 border-line pl-3">
          <figcaption className="text-role-caption text-ink-mid">
            {t(`playground.reason.quote.${line.quoteIn}`)}
          </figcaption>
          <blockquote className="break-words text-role-body text-ink-soft">{line.quote}</blockquote>
        </figure>
      )}
    </li>
  );
}

/** The result of a sort decided from facts: the lane, then why in sentences. */
export const FactsCard = forwardRef<HTMLHeadingElement, { result: SortedFacts }>(function FactsCard(
  { result },
  headingRef,
) {
  const { t, locale } = useT();
  const laneName = useLaneName();
  const lane = toLiveTier(result.tier);
  const lines = reasonLines(result, locale);
  const scam = looksLikeScam(result);
  const seconds = result.seconds.toFixed(1);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <LaneChip tier={lane} />
        <span className="text-role-caption text-ink-mid">
          {result.model
            ? t("playground.meta", { model: shortModelName(result.model), seconds })
            : t("playground.metaRule", { seconds })}
        </span>
      </div>
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-role-title tracking-tight text-ink outline-none md:text-role-page"
      >
        {t(`playground.headline.${scam ? "scam" : lane}`)}
      </h2>
      {lines.length > 0 && (
        <div className="flex flex-col gap-3.5">
          <h3 className="text-role-caption font-semibold uppercase tracking-wide text-ink-mid">
            {t("playground.why.heading", { lane: laneName(lane) })}
          </h3>
          <ul className="flex flex-col gap-3.5">
            {lines.map((line) => (
              <Reason key={`${line.key}-${line.quote ?? ""}`} line={line} />
            ))}
          </ul>
        </div>
      )}
      {result.timeZoneFallback && (
        <p className="text-role-caption text-ink-mid">{t("playground.reason.utc")}</p>
      )}
      <InKlorn what={scam ? "scam" : lane} />
      <WrongLane key={`${result.tier}-${result.seconds}`} result={result} lane={lane} />
      <CtaRow />
    </div>
  );
});
