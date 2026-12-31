"use client";

/**
 * The plans of 31 December 2026 on the billing screen (PLANS_V2_ENABLED): the
 * cards with their prices, what Free used this week, the running trial, and the
 * answers below. What each card says and does: lib/plans-v2.ts.
 */

import type { PlanChangePreview } from "@klorn/contract";
import { useState } from "react";
import { useConfirm } from "../../../../components/confirm-dialog";
import { useToast } from "../../../../components/toast";
import Button from "../../../../components/ui/button";
import { apiFetch } from "../../../../lib/api";
import { useT } from "../../../../lib/i18n";
import {
  type CardEnd,
  cardEnd,
  changeSentence,
  linesOf,
  type PersonalPlan,
  type PlanStanding,
  parseTastes,
  WEEKLY_TASTES,
} from "../../../../lib/plans-v2";
import {
  formerProPrice,
  MAX_PRICE_WEB,
  maxPrice,
  NEW_PRO_PRICE_WEB,
  PRO_PRICE_NATIVE,
} from "../../../../lib/pricing";
import { tasteDay } from "../../../../lib/taste-notice";
import { trialEndMoment } from "../../../../lib/trial-ending";
import { useDisplayTimeZone } from "../../../../lib/use-time-zone";

const CONTACT = "mailto:k0820086@gmail.com?subject=Klorn%20for%20companies";
const NAME_KEYS: Record<PersonalPlan, string> = {
  FREE: "billing.plan.free.name",
  PRO: "billing.plan.pro.name",
  MAX: "billing.plan.max.name",
};
const CARDS: readonly PersonalPlan[] = ["FREE", "PRO", "MAX"];
const QUIET_END =
  "flex min-h-11 items-center justify-center rounded-control px-3 text-center text-role-body font-medium";

export interface PlanCardsProps {
  standing: PlanStanding;
  extras: readonly string[];
  trialEndsAt: string | null;
  /** What Max costs at the provider; null = not known. */
  maxPriceCents: number | null;
  /** A checkout was just finished and its webhook is on its way: nothing may be bought twice. */
  waiting: boolean;
  onBuy: (plan: "PRO" | "MAX", shownCents?: number) => void;
  onPortal: () => void;
  onChanged: () => Promise<void> | void;
}

export function PlanCards(props: PlanCardsProps) {
  const { standing } = props;
  // On the phone Max cannot be bought, so only someone who has it sees it.
  const cards = CARDS.filter((c) => c !== "MAX" || !standing.native || standing.own === "MAX");
  return (
    <>
      <ul className="grid list-none grid-cols-1 gap-4 p-0 lg:grid-cols-3">
        {cards.map((card) => (
          <PlanCard key={card} card={card} {...props} />
        ))}
      </ul>
      <CompanyCard />
    </>
  );
}

function PlanCard({ card, ...props }: PlanCardsProps & { card: PersonalPlan }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const { standing, trialEndsAt } = props;
  const end = cardEnd(card, standing);
  const trialUntil =
    card === "PRO" && standing.onTrial && trialEndsAt
      ? trialEndMoment(trialEndsAt, locale, timeZone)
      : null;
  return (
    <li
      data-plan={card}
      className={`panel-elevated flex min-w-0 flex-col rounded-card border bg-surface-panel p-5 ${
        end === "current" || trialUntil ? "border-accent" : "border-hairline"
      }`}
    >
      <h3 className="text-role-head text-ink">{t(NAME_KEYS[card])}</h3>
      <p className="mt-0.5 text-role-body text-ink-2 [word-break:keep-all]">
        {t(`plans.${card.toLowerCase()}.for`)}
      </p>
      <Price card={card} standing={standing} maxPriceCents={props.maxPriceCents} />
      {trialUntil && (
        <p className="mt-2 text-role-body font-medium text-accent-deeper">
          {t("plans.trial.card", { date: trialUntil })}
        </p>
      )}
      <Lines keys={linesOf(card, props.extras)} />
      <div className="mt-auto pt-5">
        <CardAction card={card} end={end} {...props} />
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
    return { price, struck: regular, heard: "plans.priceRegular" };
  }
  if (native) return { price: PRO_PRICE_NATIVE, struck: null, heard: "" };
  return { price: NEW_PRO_PRICE_WEB, struck: formerProPrice(now), heard: "plans.priceWas" };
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
    <p className="mt-3 flex flex-wrap items-baseline gap-x-2 text-role-title text-ink tabular-nums">
      {struck && (
        <>
          <span className="sr-only">{t(heard, { price: struck })}</span>
          <s aria-hidden="true" className="text-role-head font-normal text-ink-2">
            {struck}
          </s>
        </>
      )}
      <span>
        {price}
        {card !== "FREE" && (
          <span className="ml-1 text-role-body font-normal text-ink-2">{t("plans.perMonth")}</span>
        )}
      </span>
      {struck && card === "MAX" && (
        <span className="text-role-body font-medium text-accent-deeper">{t("plans.launch")}</span>
      )}
    </p>
  );
}

function Lines({ keys }: { keys: readonly string[] }) {
  const { t } = useT();
  return (
    <ul className="mt-4 space-y-2">
      {keys.map((key) => (
        <li key={key} className="flex items-start gap-2 text-role-body text-ink">
          <span aria-hidden="true" className="text-state-ok-ink">
            ✓
          </span>
          <span className="min-w-0 [word-break:keep-all]">{t(key, WEEKLY_TASTES)}</span>
        </li>
      ))}
    </ul>
  );
}

function CardAction({
  card,
  end,
  waiting,
  maxPriceCents,
  onBuy,
  onPortal,
  onChanged,
}: PlanCardsProps & { card: PersonalPlan; end: CardEnd }) {
  const { t } = useT();
  const plan = t(NAME_KEYS[card]);
  if (end === "current") {
    return (
      <p className={`${QUIET_END} border border-accent text-accent-deeper`}>
        {t("billing.currentPlan")}
      </p>
    );
  }
  if (end === "included" || end === "soon") {
    return (
      <p className={`${QUIET_END} bg-hover text-ink-2`}>
        {t(end === "soon" ? "plans.soon" : "plans.included")}
      </p>
    );
  }
  if (end === "none" || card === "FREE") return null;
  if (end === "change") return <ChangeButton plan={card} name={plan} onChanged={onChanged} />;
  if (end === "portal") {
    return (
      <Button variant="secondary" size="lg" className="w-full" onClick={onPortal}>
        {t("billing.updatePaymentMethod")}
      </Button>
    );
  }
  return (
    <Button
      variant={card === "PRO" ? "primary" : "secondary"}
      size="lg"
      className="w-full"
      disabled={waiting}
      onClick={() =>
        card === "MAX" ? onBuy(card, maxPrice(maxPriceCents, new Date()).cents) : onBuy(card)
      }
    >
      {waiting ? t("billing.checkout.confirming") : t("plans.buy", { plan })}
    </Button>
  );
}

/** Pro to Max or back on the subscription there is. What it costs is said before anything happens. */
function ChangeButton({
  plan,
  name,
  onChanged,
}: {
  plan: "PRO" | "MAX";
  name: string;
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
      variant="secondary"
      size="lg"
      className="w-full"
      loading={busy}
      onClick={() => void change()}
    >
      {t("plans.changeTo", { plan: name })}
    </Button>
  );
}

function CompanyCard() {
  const { t } = useT();
  return (
    <section
      aria-labelledby="company-plan"
      className="panel-elevated mt-4 flex flex-col gap-4 rounded-card border border-hairline bg-surface-panel p-5 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="min-w-0">
        <h3 id="company-plan" className="text-role-head text-ink">
          {t("plans.company.name")}
        </h3>
        <p className="mt-0.5 text-role-body text-ink-2 [word-break:keep-all]">
          {t("plans.company.for")}
        </p>
        <Lines keys={linesOf("COMPANY", [])} />
      </div>
      <a
        href={CONTACT}
        className="focus-ring inline-flex min-h-11 shrink-0 items-center justify-center rounded-control border border-hairline-control px-5 text-role-label font-medium text-ink hover:bg-hover"
      >
        {t("billing.contactSales")}
      </a>
    </section>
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

/** What a Free account used of its weekly tastes, and the day they start afresh. */
export function TastesThisWeek({
  tastes,
  resetsAt,
}: {
  tastes: unknown;
  resetsAt: string | null | undefined;
}) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const rows = parseTastes(tastes);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="tastes-heading" className="mt-5 border-t border-hairline pt-4">
      <h3 id="tastes-heading" className="text-role-body font-semibold text-ink">
        {t("plans.tastes.title")}
      </h3>
      <dl className="mt-2 grid gap-x-8 gap-y-1 sm:grid-cols-2">
        {rows.map((taste) => (
          <div key={taste.kind} className="flex items-baseline justify-between gap-3 py-1">
            <dt className="text-role-body text-ink-2">{t(`plans.tastes.${taste.kind}`)}</dt>
            <dd className="shrink-0 text-role-body text-ink tabular-nums">
              {t("plans.tastes.used", { used: String(taste.used), limit: String(taste.limit) })}
            </dd>
          </div>
        ))}
      </dl>
      {resetsAt && !Number.isNaN(Date.parse(resetsAt)) && (
        <p className="mt-2 text-role-body text-ink-2">
          {t("plans.tastes.again", { day: tasteDay(resetsAt, locale, timeZone) })}
        </p>
      )}
      <p className="mt-1 text-role-body text-ink-2 [word-break:keep-all]">
        {t("plans.tastes.and")}
      </p>
    </section>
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
      <dl className="space-y-4">
        {answers.map((key) => (
          <div
            key={key}
            className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5"
          >
            <dt className="text-role-body font-semibold text-ink">{t(`${key}.q`)}</dt>
            <dd className="mt-1.5 text-role-body leading-relaxed text-ink-2 [word-break:keep-all]">
              {t(`${key}.a`)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
