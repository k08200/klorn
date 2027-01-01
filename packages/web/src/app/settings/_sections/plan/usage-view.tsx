"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AiShareCard } from "../../../../components/ai-share-card";
import { PAGE_SHELL } from "../../../../components/page-shell";
import EmptyState from "../../../../components/ui/empty-state";
import ErrorAlert from "../../../../components/ui/error-alert";
import LoadingState from "../../../../components/ui/loading-state";
import ResponsiveTable from "../../../../components/ui/responsive-table";
import Tabs from "../../../../components/ui/tabs";
import { apiFetch } from "../../../../lib/api";
import { useT } from "../../../../lib/i18n";
import { useAiShare } from "../../../../lib/use-ai-share";
import { PLAN_BILLING_ANCHOR, PLAN_USAGE_ANCHOR } from "../../sections";

/** The heading level of a block under the usage heading. */
type SubHeading = "h2" | "h3";

type UsagePeriod = "week" | "month" | "all";

interface UsageSummary {
  totalTokens: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCost: number;
  messageCount: number;
}

interface DailyUsage {
  date: string;
  tokens: number;
  cost: number;
  messages: number;
}

interface UsageResponse {
  period: UsagePeriod;
  since: string;
  summary: UsageSummary;
  daily: DailyUsage[];
}

interface ConversationUsage {
  conversationId: string;
  title: string;
  totalTokens: number;
  estimatedCost: number;
  messageCount: number;
}

// Translation keys only — resolved via t() at render time, since this is a
// module-level constant outside the component (hooks rule).
const PERIOD_TAB_KEYS = [
  { id: "week", labelKey: "usage.period.week" },
  { id: "month", labelKey: "usage.period.month" },
  { id: "all", labelKey: "usage.period.all" },
];

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return String(n);
}

/** Same convention as /billing: sub-cent spend reads "< $0.01", not $0.0001. */
function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return "< $0.01";
  return `$${amount.toFixed(2)}`;
}

function formatDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function StatTile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5">
      <p className="text-role-caption font-semibold uppercase tracking-wider text-ink-3 [:lang(ko)_&]:tracking-wide">
        {label}
      </p>
      <p className="mt-2 text-role-title leading-none tracking-[-0.02em] text-ink tabular-nums">
        {value}
      </p>
      {detail && <p className="mt-2 text-role-caption text-ink-2 tabular-nums">{detail}</p>}
    </div>
  );
}

function DailyActivity({ daily, heading: Heading }: { daily: DailyUsage[]; heading: SubHeading }) {
  const { t } = useT();
  const maxTokens = Math.max(...daily.map((d) => d.tokens), 1);
  return (
    <div className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5">
      <Heading className="text-role-head text-ink">{t("usage.dailyActivity.title")}</Heading>
      <p className="mt-1 text-role-caption text-ink-2">{t("usage.dailyActivity.subtitle")}</p>
      <ul className="mt-4 space-y-1">
        {daily.map((d) => (
          <li
            key={d.date}
            className="grid grid-cols-[64px_1fr_72px_64px] items-center gap-3 rounded-control px-2 py-1.5 text-role-caption transition hover:bg-hover"
          >
            <span className="text-ink-2">{formatDay(d.date)}</span>
            <span className="h-2 overflow-hidden rounded-full bg-pressed">
              <span
                className="block h-full rounded-full bg-accent"
                style={{ width: `${Math.max((d.tokens / maxTokens) * 100, 1.5)}%` }}
              />
            </span>
            <span className="text-right text-ink tabular-nums">{formatTokens(d.tokens)}</span>
            <span className="text-right text-ink-2 tabular-nums">{formatUsd(d.cost)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConversationsTable({
  conversations,
  heading: Heading,
}: {
  conversations: ConversationUsage[];
  heading: SubHeading;
}) {
  const { t } = useT();
  return (
    <div className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5">
      <Heading className="text-role-head text-ink">{t("usage.conversations.title")}</Heading>
      <p className="mt-1 text-role-caption text-ink-2">{t("usage.conversations.subtitle")}</p>
      <ResponsiveTable className="mt-4">
        <table className="min-w-[520px] w-full text-left text-role-body">
          <thead>
            <tr className="border-b border-hairline-control text-role-caption text-ink-3">
              <th scope="col" className="py-2 pr-4 font-medium">
                {t("usage.conversations.colConversation")}
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                {t("usage.conversations.colMessages")}
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                {t("usage.conversations.colTokens")}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {t("usage.conversations.colEstCost")}
              </th>
            </tr>
          </thead>
          <tbody>
            {conversations.map((c) => (
              <tr key={c.conversationId} className="border-b border-hairline last:border-0">
                <td className="max-w-[280px] truncate py-2 pr-4 text-ink">
                  {c.title || t("usage.conversations.untitled")}
                </td>
                <td className="py-2 pr-4 text-right text-ink-2 tabular-nums">{c.messageCount}</td>
                <td className="py-2 pr-4 text-right text-ink tabular-nums">
                  {formatTokens(c.totalTokens)}
                </td>
                <td className="py-2 text-right text-ink-2 tabular-nums">
                  {formatUsd(c.estimatedCost)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ResponsiveTable>
    </div>
  );
}

interface UsageViewProps {
  /**
   * Inside Settings → Plan & usage (SHELL_V3): no page frame, an h2 under the
   * section's h1 with `id="usage"` (where `/usage` lands), and the "billing"
   * link jumps to the plan block above. False is the standalone `/usage` page.
   */
  embedded?: boolean;
}

/**
 * What the account has used. The caller provides AuthGuard. While the weekly
 * limit is on for the user this is one bar (AiShareCard); otherwise the
 * dashboard of tokens and estimated cost.
 */
export function UsageView({ embedded = false }: UsageViewProps) {
  const { t } = useT();
  const { share, person, loading } = useAiShare();
  if (!share && !loading) return <UsageDashboard embedded={embedded} />;
  return (
    <div className={embedded ? "" : PAGE_SHELL}>
      {embedded ? (
        <h2 id={PLAN_USAGE_ANCHOR} className="mb-4 scroll-mt-6 text-role-head text-ink">
          {t("usage.title")}
        </h2>
      ) : (
        <h1 className="mb-4 text-role-page text-ink">{t("usage.title")}</h1>
      )}
      {share ? (
        <div className="max-w-[45rem] rounded-card border border-hairline bg-surface-panel p-5">
          <AiShareCard share={share} person={person} />
        </div>
      ) : (
        <LoadingState rows={3} />
      )}
    </div>
  );
}

function UsageDashboard({ embedded }: { embedded: boolean }) {
  const { t } = useT();
  const [period, setPeriod] = useState<UsagePeriod>("month");
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [conversations, setConversations] = useState<ConversationUsage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (p: UsagePeriod) => {
      setLoading(true);
      setError(null);
      try {
        const [u, c] = await Promise.all([
          apiFetch<UsageResponse>(`/api/usage?period=${p}`),
          apiFetch<{ conversations: ConversationUsage[] }>("/api/usage/conversations"),
        ]);
        setUsage(u);
        setConversations(c.conversations);
      } catch {
        setError(t("usage.error.load"));
      } finally {
        setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    load(period);
  }, [load, period]);

  const summary = usage?.summary;
  const hasActivity = (summary?.messageCount ?? 0) > 0;

  const periodTabs = PERIOD_TAB_KEYS.map((tab) => ({ id: tab.id, label: t(tab.labelKey) }));

  return (
    <div className={embedded ? "" : PAGE_SHELL}>
      <header className="mb-6">
        {embedded ? (
          <h2 id={PLAN_USAGE_ANCHOR} className="scroll-mt-6 text-role-head text-ink">
            {t("usage.title")}
          </h2>
        ) : (
          <h1 className="text-role-page text-ink">{t("usage.title")}</h1>
        )}
        <p className="mt-2 max-w-3xl text-role-body text-ink-2">
          {t("usage.subtitlePre")}{" "}
          {embedded ? (
            <a
              href={`#${PLAN_BILLING_ANCHOR}`}
              className="focus-ring rounded text-accent-deep hover:underline"
            >
              {t("usage.subtitleLinkLabel")}
            </a>
          ) : (
            <Link href="/billing" className="focus-ring rounded text-accent-deep hover:underline">
              {t("usage.subtitleLinkLabel")}
            </Link>
          )}
          {t("usage.subtitlePost")}
        </p>
      </header>

      <div className="mb-6">
        <Tabs
          tabs={periodTabs}
          active={period}
          onChange={(id) => setPeriod(id as UsagePeriod)}
          ariaLabel={t("usage.period.ariaLabel")}
        />
      </div>

      {error && (
        <ErrorAlert className="mb-6" onRetry={() => load(period)}>
          {error}
        </ErrorAlert>
      )}

      {loading && <LoadingState rows={3} />}

      {!loading && !error && summary && !hasActivity && (
        <div className="panel-elevated rounded-card border border-hairline bg-surface-panel">
          <EmptyState title={t("usage.empty.title")} description={t("usage.empty.description")} />
        </div>
      )}

      {!loading && !error && summary && hasActivity && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <StatTile label={t("usage.stat.estimatedCost")} value={formatUsd(summary.totalCost)} />
            <StatTile
              label={t("usage.stat.tokens")}
              value={formatTokens(summary.totalTokens)}
              detail={t("usage.stat.tokensDetail", {
                prompt: formatTokens(summary.totalPromptTokens),
                completion: formatTokens(summary.totalCompletionTokens),
              })}
            />
            <StatTile label={t("usage.stat.messages")} value={String(summary.messageCount)} />
          </div>

          {usage && usage.daily.length > 0 && (
            <DailyActivity daily={usage.daily} heading={embedded ? "h3" : "h2"} />
          )}

          {conversations && conversations.length > 0 && (
            <ConversationsTable conversations={conversations} heading={embedded ? "h3" : "h2"} />
          )}
        </div>
      )}
    </div>
  );
}
