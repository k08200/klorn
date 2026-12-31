"use client";

import { useId } from "react";
import { type AiShare, shareMoment, shareStateKey, showsBar } from "../lib/ai-share";
import { useT } from "../lib/i18n";
import { useDisplayTimeZone } from "../lib/use-time-zone";

/**
 * How much of this week's AI limit is used, and when it starts afresh: one bar
 * for every plan, no tokens and no money. The percentage is written out, so the
 * bar's length and colour carry nothing alone (WCAG 1.4.1).
 */
export function AiShareCard({ share, heading: Heading }: { share: AiShare; heading: "h2" | "h3" }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const titleId = useId();
  const stateKey = shareStateKey(share.state);
  const percent = t("aiShare.percent", { percent: String(share.percent) });
  return (
    <section
      aria-labelledby={titleId}
      className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <Heading id={titleId} className="text-role-head text-ink">
          {t("aiShare.title")}
        </Heading>
        {showsBar(share) && (
          <span className="text-role-body font-medium text-ink tabular-nums">{percent}</span>
        )}
      </div>
      {showsBar(share) && (
        <>
          <div
            role="meter"
            aria-labelledby={titleId}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={share.percent}
            aria-valuetext={percent}
            className="mt-3 h-3 overflow-hidden rounded-full border border-hairline-control bg-pressed"
          >
            <div
              className={`h-full rounded-full ${share.state === "open" ? "bg-accent-solid" : "bg-state-warn-ink"}`}
              style={{ width: `${share.percent}%` }}
            />
          </div>
          <p className="mt-3 text-role-body text-ink">
            {t("aiShare.resets", { when: shareMoment(share.resetsAt, locale, timeZone) })}
          </p>
          {stateKey && (
            <p className="mt-3 rounded-control border border-state-warn-line bg-state-warn-bg p-3 text-role-body text-ink">
              {t(stateKey, {
                when: shareMoment(share.resumesAt ?? share.resetsAt, locale, timeZone),
              })}
            </p>
          )}
          <p className="mt-2 text-role-caption text-ink-2">{t("aiShare.covers")}</p>
        </>
      )}
      {share.ownKey && <p className="mt-2 text-role-body text-ink-2">{t("aiShare.ownKey")}</p>}
    </section>
  );
}
