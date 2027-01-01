"use client";

/**
 * The plans of 31 December 2026 on the billing screen (PLANS_V2_ENABLED): the
 * cards with their prices, the running trial, and the answers below. What each card says and does: lib/plans-v2.ts.
 */

import type { PlanChangePreview } from "@klorn/contract";
import { useState } from "react";
import { useConfirm } from "../../../../components/confirm-dialog";
import { Icon, Icons } from "../../../../components/icons";
import { useToast } from "../../../../components/toast";
import Button from "../../../../components/ui/button";
import { apiFetch } from "../../../../lib/api";
import { useT } from "../../../../lib/i18n";
import {
  AI_TIMES,
  type CardEnd,
  cardEnd,
  changeSentence,
  linesOf,
  nextPlanUp,
  type PersonalPlan,
  type PlanStanding,
  SHOWN_LINES,
  WEEKLY_TASTES,
} from "../../../../lib/plans-v2";
import {
  formerProPrice,
  MAX_PRICE_WEB,
  maxPrice,
  PRO_PRICE_NATIVE,
  PRO_PRICE_WEB,
} from "../../../../lib/pricing";
import { trialEndMoment } from "../../../../lib/trial-ending";
import { PLANS_ANCHOR } from "../../../../lib/usage-person";
import { useDisplayTimeZone } from "../../../../lib/use-time-zone";

const CONTACT = "mailto:k0820086@gmail.com?subject=Klorn%20for%20companies";
const NAME_KEYS: Record<PersonalPlan, string> = {
  FREE: "billing.plan.free.name",
  PRO: "billing.plan.pro.name",
  MAX: "billing.plan.max.name",
};
const CARDS: readonly PersonalPlan[] = ["FREE", "PRO", "MAX"];
const QUIET_END =
  "flex min-h-12 items-center justify-center rounded-control px-3 text-center text-role-body font-medium";

export interface PlanCardsProps {
  standing: PlanStanding;
  extras: readonly string[];
  trialEndsAt: string | null;
  /** What Max costs at the provider; null = not known. */
  maxPriceCents: number | null;
  /** A checkout was just finished and its webhook is on its way: nothing may be bought twice. */
  waiting: boolean;
  /** What the buy buttons say while a checkout opens or rests; null = they are free. */
  opening: string | null;
  onBuy: (plan: "PRO" | "MAX", shownCents?: number) => void;
  onPortal: () => void;
  onChanged: () => Promise<void> | void;
}

export function PlanCards(props: PlanCardsProps) {
  const { t } = useT();
  const { standing } = props;
  // On the phone Max cannot be bought, so only someone who has it sees it.
  const cards = CARDS.filter((c) => c !== "MAX" || !standing.native || standing.own === "MAX");
  return (
    <>
      <h3 id={PLANS_ANCHOR} className="mb-4 scroll-mt-6 text-role-head text-ink">
        {t("plans.heading")}
      </h3>
      <ul className="grid list-none grid-cols-1 gap-4 p-0 lg:grid-cols-3">
        {cards.map((card) => (
          <PlanCard key={card} card={card} {...props} />
        ))}
      </ul>
      <CompanyRow />
    </>
  );
}

function PlanCard({ card, ...props }: PlanCardsProps & { card: PersonalPlan }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const { standing, trialEndsAt } = props;
  const end = cardEnd(card, standing);
  const next = card === nextPlanUp(standing.own);
  const mine = end === "current";
  const trialUntil =
    card === "PRO" && standing.onTrial && trialEndsAt
      ? trialEndMoment(trialEndsAt, locale, timeZone)
      : null;
  const amount = t(`plans.amount.${card.toLowerCase()}`);
  return (
    <li
      data-plan={card}
      className={`flex min-w-0 flex-col rounded-card border bg-surface-panel p-5 ${
        next ? "border-2 border-accent-solid" : "border-hairline"
      } ${mine ? "max-lg:order-last" : ""}`}
    >
      <h4 className="text-role-title text-ink">{t(NAME_KEYS[card])}</h4>
      <p className="mt-0.5 text-role-body text-ink-2 [word-break:keep-all]">
        {t(`plans.${card.toLowerCase()}.for`)}
      </p>
      {/* On a phone the plan there is needs no second telling: it is at the top of the page. */}
      <div className={mine ? "max-lg:hidden" : ""}>
        <Price card={card} standing={standing} maxPriceCents={props.maxPriceCents} />
        {trialUntil && (
          <p className="mt-2 text-role-body font-medium text-accent-deeper">
            {t("plans.trial.card", { date: trialUntil })}
          </p>
        )}
        <p className="mt-4 text-role-body font-bold text-ink [word-break:keep-all]">{amount}</p>
        <AiAmount times={AI_TIMES[card]} />
        <Lines keys={linesOf(card, props.extras)} />
      </div>
      <div className="mt-auto pt-5">
        <CardAction card={card} end={end} next={next} {...props} />
      </div>
    </li>
  );
}

/** The amount of a card, and what is struck through beside it, in words for a screen reader. */
function priceOf(card: PersonalPlan, native: boolean, maxPriceCents: number | null) {
  const now = new Date();
  if (card === "FREE") return { price: "$0", struck: null, heard: "" };
  if (card === "MAX") {
    const { price, regular } = maxPrice(maxPriceCents, now);
    return { price, struck: regular, heard: "" };
  }
  if (native) return { price: PRO_PRICE_NATIVE, struck: null, heard: "" };
  return { price: PRO_PRICE_WEB, struck: formerProPrice(now), heard: "plans.priceWas" };
}

function Price({
  card,
  standing,
  maxPriceCents,
}: {
  card: PersonalPlan;
  standing: PlanStanding;
  maxPriceCents: number | null;
}) {
  const { t } = useT();
  const { price, struck, heard } = priceOf(card, standing.native, maxPriceCents);
  if (standing.native && card === "MAX") return null;
  // Whoever bought Max at the launch price keeps it, so the price for new buyers is not theirs.
  if (standing.own === "MAX" && card === "MAX" && price !== MAX_PRICE_WEB) return null;
  return (
    <p className="mt-4 flex flex-wrap items-baseline gap-x-2 text-2xl font-bold text-ink tabular-nums">
      {struck && (
        <>
          {heard && <span className="sr-only">{t(heard, { price: struck })}</span>}
          <s
            aria-hidden={heard ? "true" : undefined}
            className="text-role-body font-normal text-ink-2"
          >
            {struck}
          </s>
        </>
      )}
      {/* $59.99 was never charged, so no word calls it a former or a regular price. */}
      {struck && card === "MAX" && <span className="sr-only">{t("plans.launch")},</span>}
      <span>
        {price}
        {card !== "FREE" && (
          <span className="ml-1 text-role-body font-normal text-ink-2">{t("plans.perMonth")}</span>
        )}
      </span>
      {struck && card === "MAX" && (
        <span aria-hidden="true" className="text-role-body font-medium text-accent-deeper">
          {t("plans.launch")}
        </span>
      )}
    </p>
  );
}

const MOST_TIMES = Math.max(...Object.values(AI_TIMES));

/** The amount as a picture: one part of three, or all three. The line above says it in words. */
function AiAmount({ times }: { times: number | undefined }) {
  const { t } = useT();
  if (!times) return null;
  return (
    <div aria-hidden="true" className="mt-2 flex items-center gap-3">
      <div className="grid flex-1 grid-cols-3 gap-1">
        {Array.from({ length: MOST_TIMES }, (_, i) => i).map((part) => (
          <span
            key={part}
            className={`h-2.5 rounded-full ${part < times ? "bg-accent-solid" : "bg-pressed"}`}
          />
        ))}
      </div>
      <span className="text-role-body font-semibold text-ink tabular-nums">
        {t("plans.amount.times", { times: String(times) })}
      </span>
    </div>
  );
}

function Lines({ keys }: { keys: readonly string[] }) {
  const { t } = useT();
  const rest = keys.slice(SHOWN_LINES);
  return (
    <>
      <LineList keys={keys.slice(0, SHOWN_LINES)} />
      {rest.length > 0 && (
        <details>
          <summary className="focus-ring mt-1 inline-flex min-h-11 cursor-pointer items-center rounded-control text-role-body font-medium text-accent-deeper">
            {t("plans.all")}
          </summary>
          <LineList keys={rest} />
        </details>
      )}
    </>
  );
}

function LineList({ keys }: { keys: readonly string[] }) {
  const { t } = useT();
  return (
    <ul className="mt-4 space-y-2">
      {keys.map((key) => (
        <li key={key} className="flex items-start gap-2 text-role-body text-ink">
          <Icon icon={Icons.check} size={20} className="text-state-ok-ink" />
          <span className="min-w-0 [word-break:keep-all]">{t(key, WEEKLY_TASTES)}</span>
        </li>
      ))}
    </ul>
  );
}

function CardAction({
  card,
  end,
  next,
  waiting,
  opening,
  maxPriceCents,
  onBuy,
  onPortal,
  onChanged,
}: PlanCardsProps & { card: PersonalPlan; end: CardEnd; next: boolean }) {
  const { t } = useT();
  const plan = t(NAME_KEYS[card]);
  if (end === "current") {
    return <p className={`${QUIET_END} bg-hover text-ink`}>{t("plans.mine")}</p>;
  }
  if (end === "included" || end === "soon") {
    return (
      <p className={`${QUIET_END} bg-hover text-ink-2`}>
        {t(end === "soon" ? "plans.soon" : "plans.included")}
      </p>
    );
  }
  if (end === "none" || card === "FREE") return null;
  if (end === "change") {
    return <ChangeButton plan={card} name={plan} next={next} onChanged={onChanged} />;
  }
  if (end === "portal") {
    return (
      <Button variant="secondary" size="lg" className="min-h-12 w-full" onClick={onPortal}>
        {t("billing.updatePaymentMethod")}
      </Button>
    );
  }
  return (
    <Button
      variant={next ? "primary" : "secondary"}
      size="lg"
      className="min-h-12 w-full"
      disabled={waiting || opening !== null}
      onClick={() =>
        card === "MAX" ? onBuy(card, maxPrice(maxPriceCents, new Date()).cents) : onBuy(card)
      }
    >
      {waiting ? t("billing.checkout.confirming") : (opening ?? t("plans.buy", { plan }))}
    </Button>
  );
}

/** Pro to Max or back on the subscription there is. What it costs is said before anything happens. */
function ChangeButton({
  plan,
  name,
  next,
  onChanged,
}: {
  plan: "PRO" | "MAX";
  name: string;
  next: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const { t, locale } = useT();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const [busy, setBusy] = useState(false);

  const send = <T,>(preview: boolean) =>
    apiFetch<T>("/api/billing/change-plan", {
      method: "POST",
      body: JSON.stringify(preview ? { plan, preview } : { plan }),
    });

  async function change() {
    if (busy) return;
    setBusy(true);
    try {
      const sentence = changeSentence(await send<PlanChangePreview>(true), locale);
      const ok = await confirm({
        title: t("plans.change.title", { plan: name }),
        message: t(sentence.key, sentence.vars),
        confirmLabel: t("plans.changeTo", { plan: name }),
      });
      if (!ok) return;
      await send(false);
      toast(t("plans.change.done", { plan: name }), "success");
      await onChanged();
    } catch {
      toast(t("plans.change.failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      variant={next ? "primary" : "secondary"}
      size="lg"
      className="min-h-12 w-full"
      loading={busy}
      onClick={() => void change()}
    >
      {t("plans.changeTo", { plan: name })}
    </Button>
  );
}

/** Companies have no price: one row and a letter to write. */
function CompanyRow() {
  const { t } = useT();
  return (
    <p className="mt-4 flex flex-wrap items-center justify-between gap-x-4 rounded-card border border-hairline bg-surface-panel px-5 py-2 text-role-body text-ink">
      {t("plans.company.ask")}
      <a
        href={CONTACT}
        className="focus-ring inline-flex min-h-11 items-center rounded-control font-medium text-accent-deeper underline underline-offset-4"
      >
        {t("billing.contactSales")}
      </a>
    </p>
  );
}

/** Under the plan's name: the trial and its end, or that there is one to come. */
export function TrialLine({ endsAt }: { endsAt: string | null }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const date = endsAt ? trialEndMoment(endsAt, locale, timeZone) : null;
  if (!date) return null;
  return (
    <p className="mt-1.5 text-role-body text-ink-2 [word-break:keep-all]">
      {t("plans.trial.now", { date })}
    </p>
  );
}

const ANSWERS = [
  "plans.faq.limits",
  "plans.faq.trial",
  "plans.faq.change",
  "plans.faq.ownKey",
  "billing.faq.manage",
  "billing.faq.paymentMethods",
];

export function PlanAnswers({ embedded, native }: { embedded: boolean; native: boolean }) {
  const { t } = useT();
  const Heading = embedded ? "h3" : "h2";
  // The phone app says nothing about paying on the web (App Store 3.1.1).
  const answers = native ? ANSWERS.slice(0, 2) : ANSWERS;
  return (
    <section className="mt-10" aria-labelledby="plan-details-heading">
      <Heading id="plan-details-heading" className="mb-4 text-role-head text-ink">
        {t("billing.planDetailsHeading")}
      </Heading>
      <div className="divide-y divide-hairline rounded-card border border-hairline bg-surface-panel px-5">
        {answers.map((key) => (
          <details key={key} className="group">
            <summary className="focus-ring flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 rounded-control py-3 text-role-body font-semibold text-ink [&::-webkit-details-marker]:hidden">
              {t(`${key}.q`)}
              <Icon
                icon={Icons.expand}
                size={20}
                className="shrink-0 text-ink-2 group-open:rotate-180"
              />
            </summary>
            <p className="pb-4 text-role-body leading-relaxed text-ink-2 [word-break:keep-all]">
              {t(`${key}.a`)}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
