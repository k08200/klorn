"use client";

import { useId } from "react";
import { type AiShare, shareMoment, shareStateKey, showsBar } from "../lib/ai-share";
import { useT } from "../lib/i18n";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { ExtraUsage } from "./extra-usage";
import { OwnAiLimitForm } from "./own-ai-limit-form";

/**
 * How much of this week's AI limit is used, and when it starts afresh: one bar
 * for every plan, no tokens and no money. Someone with their own AI key who
 * limits it gets a second bar for the key.
 */
export function AiShareCard({ share, heading: Heading }: { share: AiShare; heading: "h2" | "h3" }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const titleId = useId();
  const stateKey = shareStateKey(share.state);
  const keyPercent = share.ownKeyUse?.percent ?? null;
  // With an own key at its limit it is the key's bar that is full, not this one.
  const waiting = share.state !== "open" && !(share.state === "own_limit" && share.ownKey);
  return (
    <section
      aria-labelledby={titleId}
      className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5"
    >
      {showsBar(share) ? (
        <ShareBar
          titleId={titleId}
          title={<Heading className="text-role-head text-ink">{t("aiShare.title")}</Heading>}
          percent={share.percent}
          waiting={waiting}
        />
      ) : (
        <Heading id={titleId} className="text-role-head text-ink">
          {t("aiShare.title")}
        </Heading>
      )}
      {showsBar(share) && (
        <p className="mt-2 text-role-caption text-ink-2">{t("aiShare.covers")}</p>
      )}
      {share.ownKey && <p className="mt-2 text-role-body text-ink-2">{t("aiShare.ownKey")}</p>}
      {keyPercent !== null && (
        <div className="mt-4">
          <ShareBar
            title={
              <p className="text-role-body font-medium text-ink">{t("aiShare.ownKeyTitle")}</p>
            }
            percent={keyPercent}
            waiting={keyPercent >= 100}
          />
        </div>
      )}
      <p className="mt-3 text-role-body text-ink">
        {t("aiShare.resets", { when: shareMoment(share.resetsAt, locale, timeZone) })}
      </p>
      {stateKey && (
        <p className="mt-3 rounded-control border border-state-warn-line bg-state-warn-bg p-3 text-role-body text-ink">
          {t(stateKey, { when: shareMoment(share.resumesAt ?? share.resetsAt, locale, timeZone) })}
        </p>
      )}
      <ExtraUsage share={share} heading={Heading === "h2" ? "h3" : "h4"} />
      <OwnAiLimitForm share={share} heading={Heading === "h2" ? "h3" : "h4"} />
    </section>
  );
}

/** The percentage is written out: the bar's length and colour carry nothing alone (WCAG 1.4.1). */
function ShareBar({
  title,
  titleId,
  percent,
  waiting,
}: {
  title: React.ReactNode;
  /** Set when the title also names the section around it. */
  titleId?: string;
  percent: number;
  waiting: boolean;
}) {
  const { t } = useT();
  const ownId = useId();
  const id = titleId ?? ownId;
  const text = t("aiShare.percent", { percent: String(percent) });
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div id={id}>{title}</div>
        <span className="text-role-body font-medium text-ink tabular-nums">{text}</span>
      </div>
      <div
        role="meter"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="mt-3 h-3 overflow-hidden rounded-full border border-hairline-control bg-pressed"
      >
        <div
          className={`h-full rounded-full ${waiting ? "bg-state-warn-ink" : "bg-accent-solid"}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </>
  );
}
