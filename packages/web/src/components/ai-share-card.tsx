"use client";

import type { UsagePerson, WeeklyTasteWire } from "@klorn/contract";
import Link from "next/link";
import { type ReactNode, useId } from "react";
import { type AiShare, shareMoment } from "../lib/ai-share";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { money } from "../lib/plans-v2";
import { tasteDay } from "../lib/taste-notice";
import { trialEndMoment } from "../lib/trial-ending";
import {
  countsLeft,
  daysLeft,
  EXTRA_USAGE_ANCHOR,
  MODEL_HREF,
  NEARLY_USED_PERCENT,
  nearlyUsedWays,
  OWN_KEY_HREF,
  OWN_LIMIT_ANCHOR,
  PLANS_ANCHOR,
  showsWeek,
  type WayOn,
  waysOn,
} from "../lib/usage-person";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { ExtraUsage } from "./extra-usage";
import { OwnAiLimitForm } from "./own-ai-limit-form";

/**
 * What the account may still use, told the way its kind of person reads it best
 * (lib/usage-person.ts): Free how many are left, the free days of Pro how long
 * they last, a paid plan how much of the week is left and what used it, an own
 * key what it costs, a company seat the common pot. Once something rests, what
 * goes on, what does not and the ways on stand first. The frame around it is the
 * screen's: Settings shows plan and use as one card.
 */
export function AiShareCard({ share, person }: { share: AiShare; person: UsagePerson | null }) {
  const free = person?.who === "free";
  return (
    <div className="space-y-6">
      <LimitReached share={share} person={person} />
      {person?.trialEndsAt && <TrialDays endsAt={person.trialEndsAt} />}
      {person?.tastes && person.tastes.length > 0 && (
        <CountsLeft tastes={person.tastes} resetsAt={share.resetsAt} />
      )}
      {share.ownKey && <OwnKey share={share} person={person} />}
      {showsWeek(share, person) &&
        (person?.pot ? (
          <TeamPot pot={person.pot} resetsAt={share.resetsAt} />
        ) : (
          <Week share={share} person={person} />
        ))}
      <NearlyUsed share={share} person={person} />
      <ExtraUsage share={share} />
      {(!free || share.ownKey) && <OwnAiLimitForm share={share} />}
    </div>
  );
}

const HEAD = "text-role-head text-ink [word-break:keep-all]";
const FIGURE = "text-4xl font-bold";
const LINE = "mt-2 text-role-body text-ink-2 [word-break:keep-all]";
const LINK =
  "focus-ring inline-flex min-h-11 items-center rounded-control font-medium text-accent-deeper underline underline-offset-4";
const CHOICE =
  "focus-ring inline-flex min-h-11 items-center justify-center rounded-full px-5 text-role-body font-medium";
const FIRST = "bg-accent-solid text-accent-solid-ink";
const PLAIN = "border border-hairline-control bg-surface-panel text-ink hover:bg-hover";

function TrialDays({ endsAt }: { endsAt: string }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const days = daysLeft(endsAt, new Date());
  const date = trialEndMoment(endsAt, locale, timeZone);
  return (
    <section>
      <h3 className="text-role-title text-ink">
        {days === 1
          ? t("usagePerson.trial.lastDay")
          : t("usagePerson.trial.title", { days: String(days) })}
      </h3>
      {date && <p className={LINE}>{t("usagePerson.trial.until", { date })}</p>}
    </section>
  );
}

/** Free: pieces, not percent. */
function CountsLeft({ tastes, resetsAt }: { tastes: WeeklyTasteWire[]; resetsAt: string }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const day = tasteDay(resetsAt, locale, timeZone);
  return (
    <section>
      <h3 className={HEAD}>{t("usagePerson.free.title")}</h3>
      <dl className="mt-2">
        {countsLeft(tastes).map(({ kind, left, percent }) => (
          <div key={kind} className="py-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <dt className={`text-role-body ${left === 0 ? "text-ink-2" : "text-ink"}`}>
                {t(`plans.tastes.${kind}`)}
              </dt>
              <dd
                className={`text-role-body font-semibold tabular-nums ${left === 0 ? "text-state-warn-ink" : "text-ink"}`}
              >
                {left === 0
                  ? t("usagePerson.free.gone")
                  : t(
                      `usagePerson.free.${kind === "bulk" || kind === "question" ? "leftOnce" : "left"}`,
                      { count: String(left) },
                    )}
              </dd>
            </div>
            <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-pressed">
              <div
                className="h-full rounded-full bg-accent-solid"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        ))}
      </dl>
      <p className={LINE}>
        {t("usagePerson.free.again", { day })} {t("usagePerson.free.note")}
      </p>
    </section>
  );
}

/** Any paid week, and the week of the free days. */
function Week({ share, person }: { share: AiShare; person: UsagePerson | null }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const id = useId();
  return (
    <section>
      <h3 id={id} className={HEAD}>
        {t("usagePerson.week")}
      </h3>
      <Used percent={share.percent} />
      <Bar labelledBy={id} percent={share.percent} />
      <p className={LINE}>
        {t("usagePerson.refill", { when: shareMoment(share.resetsAt, locale, timeZone) })}
      </p>
      {person && person.most.length > 0 && <Most person={person} />}
    </section>
  );
}

/** The one big figure of the card. */
function Used({ percent }: { percent: number }) {
  const { t } = useT();
  return (
    <p className="mt-1 text-ink tabular-nums">
      <span className={FIGURE}>{percent}%</span> {t("usagePerson.used")}
    </p>
  );
}

/** What kind of work, in which model: the way to make the week last is to change that. */
function Most({ person }: { person: UsagePerson }) {
  const { t } = useT();
  return (
    <div className="mt-5">
      <h4 className="text-role-body font-semibold text-ink">{t("usagePerson.most")}</h4>
      <ul className="mt-1 divide-y divide-hairline">
        {person.most.map(({ work, model, percent }) => (
          <li key={`${work} ${model}`} className="flex items-baseline justify-between gap-4 py-2">
            <span className="min-w-0 text-role-body text-ink">
              {t(work === "pictures" ? "usagePerson.pictures" : `workModels.kind.${work}`)}
              <span className="ml-2 text-ink-2">{model}</span>
            </span>
            <span className="text-role-body text-ink tabular-nums">{percent}%</span>
          </li>
        ))}
      </ul>
      {person.smaller && (
        <p className="flex flex-wrap items-center gap-x-3 text-role-body text-ink-2">
          {t("usagePerson.most.smaller", { model: person.smaller })}
          <Link href={MODEL_HREF} className={LINK}>
            {t("usagePerson.near.smaller")}
          </Link>
        </p>
      )}
    </div>
  );
}

function OwnKey({ share, person }: { share: AiShare; person: UsagePerson | null }) {
  const { t, locale } = useT();
  const id = useId();
  const month = person?.ownKeyMonthCents ?? null;
  const used = share.ownKeyUse?.percent ?? null;
  const said = used === null ? "" : t("aiShare.percent", { percent: String(used) });
  return (
    <section>
      <h3 className={HEAD}>{t("usagePerson.key.title")}</h3>
      {month !== null && (
        <p className={`mt-1 text-ink tabular-nums ${FIGURE}`}>
          {t("usagePerson.key.month", { amount: money(month, "USD", locale) })}
        </p>
      )}
      <p className={LINE}>{t("usagePerson.key.none")}</p>
      {used !== null && (
        <div className="mt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <p id={id} className="text-role-body font-medium text-ink">
              {t("usagePerson.key.week")}
            </p>
            <span className="text-role-body font-medium text-ink tabular-nums">{said}</span>
          </div>
          <Bar labelledBy={id} percent={used} />
        </div>
      )}
    </section>
  );
}

/** A company seat: what the holder used, what the team used together, and no name. */
function TeamPot({ pot, resetsAt }: { pot: NonNullable<UsagePerson["pot"]>; resetsAt: string }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const others = Math.max(0, pot.usedPercent - pot.minePercent);
  return (
    <section>
      <h3 className={HEAD}>{t("usagePerson.pot.title")}</h3>
      <Used percent={pot.usedPercent} />
      <div
        aria-hidden="true"
        className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-pressed"
      >
        <div className="h-full bg-accent-solid" style={{ width: `${pot.minePercent}%` }} />
        <div className="h-full bg-ink-3" style={{ width: `${others}%` }} />
      </div>
      <dl className="mt-3 space-y-1">
        <Part colour="bg-accent-solid" name={t("usagePerson.pot.mine")} percent={pot.minePercent} />
        <Part colour="bg-ink-3" name={t("usagePerson.pot.others")} percent={others} />
      </dl>
      <p className={LINE}>
        {t("usagePerson.refill", { when: shareMoment(resetsAt, locale, timeZone) })}
      </p>
      <p className="mt-1 text-role-caption text-ink-2 [word-break:keep-all]">
        {t("usagePerson.pot.note")}
      </p>
    </section>
  );
}

function Part({ colour, name, percent }: { colour: string; name: string; percent: number }) {
  return (
    <div className="flex items-center justify-between gap-4 text-role-body text-ink">
      <dt className="flex items-center gap-2">
        <span aria-hidden="true" className={`size-3 rounded-full ${colour}`} />
        {name}
      </dt>
      <dd className="tabular-nums">{percent}%</dd>
    </div>
  );
}

/** From 80 %: the two ways to make it last, before anything stops. */
function NearlyUsed({ share, person }: { share: AiShare; person: UsagePerson | null }) {
  const { t } = useT();
  const ways = nearlyUsedWays(share, person, isNativePlatform());
  if (ways.length === 0) return null;
  return (
    <section className="rounded-control border border-state-info-line bg-state-info-bg p-4">
      <h3 className="text-role-body font-semibold text-ink">{t("usagePerson.near.title")}</h3>
      <div className="mt-3 flex flex-wrap gap-2">
        {ways.map((way) => (
          <Way
            key={way}
            first={false}
            href={way === "smaller" ? MODEL_HREF : `#${EXTRA_USAGE_ANCHOR}`}
          >
            {t(`usagePerson.near.${way}`)}
          </Way>
        ))}
      </div>
    </section>
  );
}

const WAY_HREF: Record<WayOn, string> = {
  extra: `#${EXTRA_USAGE_ANCHOR}`,
  ownKey: OWN_KEY_HREF,
  ownLimit: `#${OWN_LIMIT_ANCHOR}`,
  pro: `#${PLANS_ANCHOR}`,
  max: `#${PLANS_ANCHOR}`,
};

/** What goes on, what rests and until when, and how to go on now. */
function LimitReached({ share, person }: { share: AiShare; person: UsagePerson | null }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  if (share.state === "open") return null;
  const when = shareMoment(share.resumesAt ?? share.resetsAt, locale, timeZone);
  const smaller = share.state === "smaller_only";
  const goesOn = share.state === "used_up" ? "goesOn.simple" : "goesOn.what";
  const ways = waysOn(share, person, isNativePlatform());
  return (
    <section
      role="status"
      className="rounded-control border border-state-warn-line bg-state-warn-bg p-4"
    >
      <h3 className={HEAD}>{t(`usagePerson.limit.${share.state}`)}</h3>
      {smaller ? (
        <p className="mt-2 text-role-body text-ink [word-break:keep-all]">
          {t("usagePerson.limit.smaller", {
            when,
            model: person?.smaller ?? t("usagePerson.limit.smaller.model"),
          })}
        </p>
      ) : (
        <dl className="mt-3 space-y-3 text-role-body text-ink [word-break:keep-all]">
          <div>
            <dt className="font-semibold">{t("usagePerson.limit.goesOn")}</dt>
            <dd className="mt-0.5">{t(`usagePerson.limit.${goesOn}`)}</dd>
          </div>
          <div>
            <dt className="font-semibold">{t("usagePerson.limit.rests", { when })}</dt>
            <dd className="mt-0.5">{t("usagePerson.limit.rests.what")}</dd>
          </div>
        </dl>
      )}
      {ways.length > 0 && (
        <>
          <p className="mt-4 text-role-body font-semibold text-ink">
            {t(smaller ? "usagePerson.limit.smaller.ways" : "usagePerson.limit.ways")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {ways.map((way, i) => (
              <Way key={way} first={i === 0} href={WAY_HREF[way]}>
                {t(`usagePerson.way.${way}`)}
              </Way>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** The first way on is the one blue button of the card. */
function Way({ href, first, children }: { href: string; first: boolean; children: ReactNode }) {
  const look = `${CHOICE} ${first ? FIRST : PLAIN}`;
  if (href.startsWith("#")) {
    return (
      <a href={href} className={look}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={look}>
      {children}
    </Link>
  );
}

/** The percentage is written out beside it: length and colour carry nothing alone (WCAG 1.4.1). */
function Bar({ labelledBy, percent }: { labelledBy: string; percent: number }) {
  const { t } = useT();
  return (
    <div
      role="meter"
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={t("aiShare.percent", { percent: String(percent) })}
      className="mt-3 h-2.5 overflow-hidden rounded-full bg-pressed"
    >
      <div
        className={`h-full rounded-full ${percent >= NEARLY_USED_PERCENT ? "bg-state-warn-ink" : "bg-accent-solid"}`}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
