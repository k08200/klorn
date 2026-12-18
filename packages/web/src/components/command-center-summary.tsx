"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import type { AttentionItem, InboxSummary, TodaySection } from "../lib/inbox-summary";
import { useDisplayTimeZone } from "../lib/use-time-zone";

const EMPTY_SUMMARY: InboxSummary = {
  top3: [],
  today: { events: [], overdueTasks: [], todayTasks: [] },
};

function normalizeSummary(summary: Partial<InboxSummary> | null | undefined): InboxSummary {
  return {
    top3: Array.isArray(summary?.top3) ? summary.top3 : [],
    today: {
      events: Array.isArray(summary?.today?.events) ? summary.today.events : [],
      overdueTasks: Array.isArray(summary?.today?.overdueTasks) ? summary.today.overdueTasks : [],
      todayTasks: Array.isArray(summary?.today?.todayTasks) ? summary.today.todayTasks : [],
    },
  };
}

export default function CommandCenterSummary() {
  const [data, setData] = useState<InboxSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const summary = await apiFetch<InboxSummary>("/api/inbox/summary").catch(() => EMPTY_SUMMARY);
      setData(normalizeSummary(summary));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const handler = () => refresh();
    window.addEventListener("conversations-updated", handler);
    return () => window.removeEventListener("conversations-updated", handler);
  }, [refresh]);

  const todayHasContent =
    data.today.events.length + data.today.overdueTasks.length + data.today.todayTasks.length > 0;

  if (loading && data.top3.length === 0 && !todayHasContent) {
    return null;
  }

  if (data.top3.length === 0 && !todayHasContent) {
    return null;
  }

  return (
    <section className="mb-6 space-y-4" aria-label="Command center summary">
      {data.top3.length > 0 && <Top3Section items={data.top3} />}
      {todayHasContent && <TodaySectionView section={data.today} />}
    </section>
  );
}

function Top3Section({ items }: { items: AttentionItem[] }) {
  return (
    <div className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel">
      <div className="flex items-center justify-between border-b border-line-soft px-4 py-3">
        <h2 className="text-role-head text-ink">Needs attention now</h2>
        <span className="text-role-caption tabular-nums text-ink-dim">Top {items.length}</span>
      </div>
      <ol className="divide-y divide-line-soft">
        {items.map((item, idx) => (
          <li key={`${item.kind}_${item.id}`} className="row-wash relative">
            <span
              aria-hidden="true"
              className="absolute left-0 top-0 h-full w-[3px] bg-accent-light"
            />
            <AttentionRow item={item} index={idx + 1} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function AttentionRow({ item, index }: { item: AttentionItem; index: number }) {
  const badge = badgeFor(item);
  const timeZone = useDisplayTimeZone();
  const body = bodyFor(item, timeZone);
  const href = hrefFor(item);
  const content = (
    <div className="flex items-start gap-3 px-4 py-3 pl-5">
      <span className="mt-0.5 w-4 shrink-0 text-center text-role-caption font-semibold tabular-nums text-ink-dim">
        {index}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${badge.className}`}
          >
            {badge.label}
          </span>
          <span className="truncate text-role-body text-ink">{body.title}</span>
        </div>
        {body.subtitle && (
          <p className="mt-1 line-clamp-1 text-role-caption text-ink-mid">{body.subtitle}</p>
        )}
        <DecisionTrace item={item} />
      </div>
    </div>
  );
  return href ? (
    <Link href={href} className="block">
      {content}
    </Link>
  ) : (
    content
  );
}

function DecisionTrace({ item }: { item: AttentionItem }) {
  const timeZone = useDisplayTimeZone();
  const decision = item.decision;
  const facts = decision.evidence.slice(0, 2);
  if (!decision.costOfIgnoring && facts.length === 0) return null;

  return (
    <div className="mt-2 grid gap-1.5 rounded-control border border-line-soft bg-surface-raised/60 p-2">
      {decision.costOfIgnoring && (
        <p className="line-clamp-2 text-role-caption leading-4 text-ink-mid">
          Cost: {displayText(decision.costOfIgnoring, timeZone)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-medium text-ink-mid">
          Confidence {Math.round(decision.confidence * 100)}%
        </span>
        {decision.suggestedAction && (
          <span className="rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-medium text-accent-deep ring-1 ring-inset ring-accent/20">
            {displayText(decision.suggestedAction, timeZone)}
          </span>
        )}
        {facts.map((fact) => (
          <span
            key={`${fact.label}:${fact.value}`}
            className="max-w-full truncate rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-medium text-ink-mid"
          >
            {displayText(fact.label, timeZone)}: {displayText(fact.value, timeZone)}
          </span>
        ))}
      </div>
    </div>
  );
}

function badgeFor(item: AttentionItem): { label: string; className: string } {
  switch (item.kind) {
    case "pending_action":
      return {
        label: "Needs approval",
        className: "bg-accent/10 text-accent-deep ring-1 ring-inset ring-accent/20",
      };
    case "overdue_task":
      return {
        label: "Overdue",
        className: "bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20",
      };
    case "today_event":
      return {
        label: "Starting soon",
        className: "bg-accent/10 text-accent-deep ring-1 ring-inset ring-accent/20",
      };
    case "agent_proposal":
      return {
        label: "Decision proposal",
        className: "bg-accent/10 text-accent-deep ring-1 ring-inset ring-accent/20",
      };
    case "commitment":
      if (item.attentionType === "COMMITMENT_OVERDUE") {
        return {
          label: "Overdue commitment",
          className: "bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20",
        };
      }
      if (item.attentionType === "COMMITMENT_UNCONFIRMED") {
        return {
          label: "Needs confirmation",
          className: "bg-violet-500/10 text-violet-600 ring-1 ring-inset ring-violet-500/20",
        };
      }
      return {
        label: "Commitment due",
        className: "bg-emerald-500/10 text-state-ok-ink ring-1 ring-inset ring-emerald-500/20",
      };
  }
}

function bodyFor(
  item: AttentionItem,
  timeZone: string,
): { title: string; subtitle: string | null } {
  switch (item.kind) {
    case "pending_action":
      return {
        title: displayText(item.label, timeZone),
        subtitle: item.reasoning ? displayText(item.reasoning, timeZone) : null,
      };
    case "overdue_task":
      return {
        title: displayText(item.title, timeZone),
        subtitle: `${item.daysOverdue}d overdue`,
      };
    case "today_event":
      return {
        title: displayText(item.title, timeZone),
        subtitle: formatEventSubtitle(item.startTime, item.minutesAway, item.location, timeZone),
      };
    case "agent_proposal":
      return {
        title: stripEvePrefix(item.title, timeZone),
        subtitle: displayText(item.message, timeZone),
      };
    case "commitment":
      return {
        title: displayText(item.title, timeZone),
        subtitle:
          [
            ownerLabel(item.owner),
            dueLabel(item, timeZone),
            item.description ? displayText(item.description, timeZone) : null,
          ]
            .filter(Boolean)
            .join(" · ") || null,
      };
  }
}

function hrefFor(item: AttentionItem): string | null {
  switch (item.kind) {
    case "pending_action":
      return "/inbox";
    case "overdue_task":
      return null;
    case "today_event":
      return "/calendar";
    case "agent_proposal":
      return item.link ?? null;
    case "commitment":
      return null;
  }
}

function ownerLabel(owner: string): string | null {
  switch (owner) {
    case "USER":
      return "Your commitment";
    case "COUNTERPARTY":
      return "Counterparty commitment";
    case "TEAM":
      return "Team commitment";
    case "UNKNOWN":
      return "Owner unknown";
    default:
      return null;
  }
}

function dueLabel(
  item: Extract<AttentionItem, { kind: "commitment" }>,
  timeZone: string,
): string | null {
  if (item.dueText) return item.dueText;
  if (!item.dueAt) return null;
  return formatDate(item.dueAt, timeZone);
}

function stripEvePrefix(title: string, timeZone: string): string {
  const legacyPrefix = "[EV" + "E]";
  if (title.startsWith("[Klorn]")) return title.slice(8).trim();
  if (title.startsWith("[Eve]")) return title.slice(5).trim();
  if (title.startsWith(legacyPrefix)) return title.slice(5).trim();
  return displayText(title, timeZone);
}

function displayText(value: string | null | undefined, timeZone: string): string {
  const text = value ?? "";
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    return new Date(text).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    });
  }
  return text.replace(/\bEVE\b/g, "Klorn").replace(/\bEve\b/g, "Klorn");
}

function formatEventSubtitle(
  startTime: string,
  minutesAway: number,
  location: string | null,
  timeZone: string,
): string {
  const time = new Date(startTime).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
  const inMin =
    minutesAway <= 0
      ? "In progress"
      : minutesAway < 60
        ? `in ${minutesAway}m`
        : `in ${Math.round(minutesAway / 60)}h`;
  return location ? `${time} · ${inMin} · ${location}` : `${time} · ${inMin}`;
}

function TodaySectionView({ section }: { section: TodaySection }) {
  const timeZone = useDisplayTimeZone();
  return (
    <div className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
      <h2 className="mb-3 text-role-head text-ink">Today at a glance</h2>
      <div className="space-y-3">
        {section.events.length > 0 && (
          <SubList
            label="Today"
            items={section.events.map((e) => ({
              key: e.id,
              primary: e.title,
              secondary: formatTime(e.startTime, timeZone),
            }))}
          />
        )}
        {section.overdueTasks.length > 0 && (
          <SubList
            label="Overdue"
            tone="warn"
            items={section.overdueTasks.map((t) => ({
              key: t.id,
              primary: t.title,
              secondary: t.dueDate ? formatDate(t.dueDate, timeZone) : null,
            }))}
          />
        )}
        {section.todayTasks.length > 0 && (
          <SubList
            label="Due today"
            items={section.todayTasks.map((t) => ({
              key: t.id,
              primary: t.title,
              secondary: priorityLabel(t.priority),
            }))}
          />
        )}
      </div>
    </div>
  );
}

interface SubListItem {
  key: string;
  primary: string;
  secondary: string | null;
}

function SubList({ label, items, tone }: { label: string; items: SubListItem[]; tone?: "warn" }) {
  const labelClass = tone === "warn" ? "text-rose-600" : "text-ink-mid";
  return (
    <div>
      <p className={`text-role-caption font-medium mb-1.5 ${labelClass}`}>
        {label} · {items.length}
      </p>
      <ul className="space-y-1">
        {items.slice(0, 3).map((it) => (
          <li
            key={it.key}
            className="flex items-center gap-2 text-role-body text-ink px-2 py-1 rounded border border-transparent hover:border-line"
          >
            <span className="truncate flex-1">{it.primary}</span>
            {it.secondary && (
              <span className="text-role-caption text-ink-dim shrink-0">{it.secondary}</span>
            )}
          </li>
        ))}
        {items.length > 3 && (
          <li className="text-role-caption text-ink-mid px-2">+{items.length - 3} more</li>
        )}
      </ul>
    </div>
  );
}

function formatTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
}

function formatDate(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
}

function priorityLabel(p: string): string | null {
  const up = p.toUpperCase();
  if (up === "URGENT") return "Urgent";
  if (up === "HIGH") return "High";
  if (up === "MEDIUM") return "Medium";
  if (up === "LOW") return "Low";
  return null;
}
