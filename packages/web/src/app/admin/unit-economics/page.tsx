"use client";

import { useCallback, useEffect, useState } from "react";
import AuthGuard from "../../../components/auth-guard";
import ResponsiveTable from "../../../components/ui/responsive-table";
import { type Segment, SegmentedControl } from "../../../components/ui/segmented-control";
import { apiFetch } from "../../../lib/api";

/**
 * Admin → AI unit economics: what each feature costs per Free / Pro user-day
 * and whether the Pro price covers it (GET /api/admin/llm-unit-economics).
 * Aggregates only. The API answers 404 while LLM_UNIT_ECONOMICS_ENABLED is
 * off, and the page says so.
 */

interface Spread {
  meanUsd: number;
  p50Usd: number;
  p90Usd: number;
  maxUsd: number;
}

interface FeaturePlanCost extends Spread {
  userDays: number;
  users: number;
  calls: number;
  shareOfActiveUserDayUsd: number;
  overAlert: boolean;
}

interface FeatureEconomics {
  feature: string;
  calls: number;
  usdPerCall: number;
  klornUsd: number;
  byPlan: Record<string, FeaturePlanCost>;
}

interface PlanEconomics extends Spread {
  userDays: number;
  users: number;
  calls: number;
  monthEveryDayUsd: number;
  monthObserved: Spread | null;
}

interface ProMargin {
  listMonthlyUsd: number;
  netMonthlyUsd: number;
  breakevenUsdPerDay: number;
  everyDay: { meanUsd: number; p90Usd: number; maxUsd: number };
  observed: { meanUsd: number; p50Usd: number; p90Usd: number; maxUsd: number } | null;
  coversP90: boolean;
}

type Alert =
  | {
      kind: "feature-user-day";
      feature: string;
      plan: string;
      meanUsdPerUserDay: number;
      thresholdUsd: number;
    }
  | { kind: "pro-margin"; p90MonthlyCostUsd: number; netMonthlyUsd: number };

interface UnitEconomicsReport {
  window: { days: number; since: string; until: string };
  alertThresholdUsdPerUserDay: number;
  features: FeatureEconomics[];
  plans: Record<string, PlanEconomics>;
  proMargin: ProMargin | null;
  pricing: { proListMonthlyUsd: number; proNetMonthlyUsd: number; paymentFee: string };
  alerts: Alert[];
}

type WindowId = "1" | "7" | "30";
const WINDOWS: ReadonlyArray<Segment<WindowId>> = [
  { id: "1", label: "Yesterday" },
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
];

/** Plans shown as columns, in this order; any other plan in the data follows. */
const PLAN_ORDER = ["FREE", "PRO", "PRO_TRIAL", "MAX", "TEAM", "ENTERPRISE", "ADMIN"];
const PLAN_LABEL: Record<string, string> = {
  FREE: "Free",
  PRO: "Pro",
  PRO_TRIAL: "Pro trial",
  MAX: "Max",
  TEAM: "Team",
  ENTERPRISE: "Enterprise",
  ADMIN: "Staff",
};

function usd(value: number): string {
  if (value === 0) return "$0";
  const abs = Math.abs(value);
  const digits = abs < 0.01 ? 4 : abs < 1 ? 3 : 2;
  return `${value < 0 ? "−" : ""}$${abs.toFixed(digits)}`;
}

function planLabel(plan: string): string {
  return PLAN_LABEL[plan] ?? plan;
}

function orderedPlans(report: UnitEconomicsReport): string[] {
  const seen = new Set(Object.keys(report.plans));
  for (const f of report.features) for (const p of Object.keys(f.byPlan)) seen.add(p);
  const known = PLAN_ORDER.filter((p) => seen.has(p));
  const rest = [...seen].filter((p) => !PLAN_ORDER.includes(p)).sort();
  return [...known, ...rest];
}

function alertText(alert: Alert): string {
  if (alert.kind === "pro-margin") {
    return `The p90 Pro user costs ${usd(alert.p90MonthlyCostUsd)} of AI a month, more than the ${usd(alert.netMonthlyUsd)} Pro brings in after fees.`;
  }
  return `${alert.feature} costs ${usd(alert.meanUsdPerUserDay)} per ${planLabel(alert.plan)} user-day, over the ${usd(alert.thresholdUsd)} line.`;
}

function marginClass(value: number): string {
  return value < 0 ? "text-state-danger-ink" : "text-state-ok-ink";
}

export default function UnitEconomicsPage() {
  return (
    <AuthGuard>
      <UnitEconomicsView />
    </AuthGuard>
  );
}

function UnitEconomicsView() {
  const [windowId, setWindowId] = useState<WindowId>("7");
  const [report, setReport] = useState<UnitEconomicsReport | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "off" | "error">("loading");

  const load = useCallback(async (days: WindowId) => {
    setState("loading");
    try {
      const data = await apiFetch<UnitEconomicsReport>(
        `/api/admin/llm-unit-economics?days=${days}`,
      );
      setReport(data);
      setState("ready");
    } catch (err) {
      setReport(null);
      setState(err instanceof Error && err.message.startsWith("API 404") ? "off" : "error");
    }
  }, []);

  useEffect(() => {
    void load(windowId);
  }, [load, windowId]);

  return (
    <div className="min-h-dvh px-4 pb-28 pt-6 text-ink sm:px-6 md:py-10">
      <div className="mx-auto max-w-6xl">
        <header className="mb-6">
          <h1 className="text-role-page text-ink">AI unit economics</h1>
          <p className="mt-2 max-w-3xl text-role-body text-ink-2">
            What each feature costs Klorn per Free and per Pro user-day, and whether the Pro price
            covers it. A user-day is one user on one UTC day with at least one AI call Klorn paid
            for. Calls on a user's own key are left out of the per-user figures. Aggregates only.
          </p>
        </header>

        <div className="mb-6">
          <SegmentedControl
            segments={WINDOWS}
            value={windowId}
            onChange={setWindowId}
            ariaLabel="Window"
          />
        </div>

        {state === "loading" && <p className="text-role-body text-ink-3">Loading…</p>}
        {state === "off" && (
          <p className="rounded-card border border-hairline bg-surface-panel p-6 text-role-body text-ink-2">
            This report is off. Set LLM_UNIT_ECONOMICS_ENABLED=true on the API to turn it on. Plans
            are recorded per call from then on; older calls use each user's plan now.
          </p>
        )}
        {state === "error" && (
          <p role="alert" className="text-role-body text-state-danger-ink">
            The report could not be loaded. Try again in a moment.
          </p>
        )}
        {state === "ready" && report && <ReportView report={report} />}
      </div>
    </div>
  );
}

function ReportView({ report }: { report: UnitEconomicsReport }) {
  const plans = orderedPlans(report);
  return (
    <>
      <p className="mb-4 text-role-caption tabular-nums text-ink-3">
        {report.window.since.slice(0, 10)} to {report.window.until.slice(0, 10)} (UTC, end
        excluded). Alert line: {usd(report.alertThresholdUsdPerUserDay)} per user-day.
      </p>

      {report.alerts.length > 0 && (
        <section
          aria-label="Alerts"
          className="mb-6 rounded-control border border-state-warn-line bg-state-warn-bg p-4"
        >
          <ul className="list-disc space-y-1 pl-5 text-role-body text-state-warn-ink">
            {report.alerts.map((alert) => (
              <li
                key={alert.kind === "pro-margin" ? "pro-margin" : `${alert.feature}:${alert.plan}`}
              >
                {alertText(alert)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <ProMarginCard report={report} />
      <PlanTable report={report} plans={plans} />
      <FeatureTable report={report} plans={plans} />
    </>
  );
}

function ProMarginCard({ report }: { report: UnitEconomicsReport }) {
  const m = report.proMargin;
  return (
    <section className="mb-6 rounded-card border border-hairline bg-surface-panel p-5">
      <h2 className="text-role-head text-ink">Does Pro cover its AI cost?</h2>
      <p className="mt-1 text-role-meta text-ink-2">
        Pro {usd(report.pricing.proListMonthlyUsd)} a month, {usd(report.pricing.proNetMonthlyUsd)}{" "}
        after the payment fee ({report.pricing.paymentFee}). AI only: hosting and support are not
        counted.
      </p>
      {m === null ? (
        <p className="mt-3 text-role-body text-ink-3">No paying Pro user used AI in this window.</p>
      ) : (
        <dl className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="Break-even AI cost per day" value={usd(m.breakevenUsdPerDay)} />
          <Stat
            label="Margin, mean user active daily"
            value={usd(m.everyDay.meanUsd)}
            tone={marginClass(m.everyDay.meanUsd)}
          />
          <Stat
            label="Margin, p90 user active daily"
            value={usd(m.everyDay.p90Usd)}
            tone={marginClass(m.everyDay.p90Usd)}
          />
          <Stat
            label="Margin, p90 observed month"
            value={m.observed ? usd(m.observed.p90Usd) : "—"}
            tone={m.observed ? marginClass(m.observed.p90Usd) : undefined}
          />
        </dl>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-role-caption text-ink-3">{label}</dt>
      <dd className={`mt-1 text-role-title tabular-nums ${tone ?? "text-ink"}`}>{value}</dd>
    </div>
  );
}

function PlanTable({ report, plans }: { report: UnitEconomicsReport; plans: string[] }) {
  const rows = plans.filter((p) => report.plans[p]);
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-role-head text-ink">Cost per user-day, all features</h2>
      <ResponsiveTable>
        <table className="w-full text-left text-role-body tabular-nums">
          <thead className="text-role-caption text-ink-3">
            <tr>
              <th className="px-3 py-2">Plan</th>
              <th className="px-3 py-2">Users</th>
              <th className="px-3 py-2">User-days</th>
              <th className="px-3 py-2">Mean</th>
              <th className="px-3 py-2">p50</th>
              <th className="px-3 py-2">p90</th>
              <th className="px-3 py-2">Max</th>
              <th className="px-3 py-2">Month, active daily</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {rows.map((plan) => {
              const p = report.plans[plan];
              return (
                <tr key={plan}>
                  <td className="px-3 py-2 text-ink">{planLabel(plan)}</td>
                  <td className="px-3 py-2">{p.users}</td>
                  <td className="px-3 py-2">{p.userDays}</td>
                  <td className="px-3 py-2">{usd(p.meanUsd)}</td>
                  <td className="px-3 py-2">{usd(p.p50Usd)}</td>
                  <td className="px-3 py-2">{usd(p.p90Usd)}</td>
                  <td className="px-3 py-2">{usd(p.maxUsd)}</td>
                  <td className="px-3 py-2">{usd(p.monthEveryDayUsd)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ResponsiveTable>
    </section>
  );
}

function FeatureTable({ report, plans }: { report: UnitEconomicsReport; plans: string[] }) {
  return (
    <section>
      <h2 className="mb-2 text-role-head text-ink">By feature</h2>
      <p className="mb-2 text-role-meta text-ink-2">
        Per plan: mean cost on the days a user used the feature (p90 in brackets). Unit cost is one
        call, whoever paid.
      </p>
      <ResponsiveTable>
        <table className="w-full text-left text-role-body tabular-nums">
          <thead className="text-role-caption text-ink-3">
            <tr>
              <th className="px-3 py-2">Feature</th>
              <th className="px-3 py-2">Calls</th>
              <th className="px-3 py-2">Per call</th>
              <th className="px-3 py-2">Klorn paid</th>
              {plans.map((plan) => (
                <th key={plan} className="px-3 py-2">
                  {planLabel(plan)} / user-day
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {report.features.map((f) => (
              <tr key={f.feature}>
                <td className="px-3 py-2 font-mono text-role-caption text-ink">{f.feature}</td>
                <td className="px-3 py-2">{f.calls}</td>
                <td className="px-3 py-2">{usd(f.usdPerCall)}</td>
                <td className="px-3 py-2">{usd(f.klornUsd)}</td>
                {plans.map((plan) => {
                  const c = f.byPlan[plan];
                  if (!c) {
                    return (
                      <td key={plan} className="px-3 py-2 text-ink-3">
                        —
                      </td>
                    );
                  }
                  return (
                    <td
                      key={plan}
                      className={`px-3 py-2 ${c.overAlert ? "font-semibold text-state-danger-ink" : ""}`}
                    >
                      {usd(c.meanUsd)} <span className="text-ink-3">({usd(c.p90Usd)})</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ResponsiveTable>
    </section>
  );
}
