"use client";

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { AiAllowanceBanner } from "../../components/ai-allowance-banner";
import AuthGuard from "../../components/auth-guard";
import BriefingCard from "../../components/briefing-card";
import CommandCenterSummary from "../../components/command-center-summary";
import type { CommitmentItem } from "../../components/commitment-card";
import { FirewallBoard } from "../../components/firewall-board";
import { HubHandoff } from "../../components/hub-handoff";
import PmfCard from "../../components/pmf-card";
import { ProFeatureNotice } from "../../components/pro-feature-notice";
import { RejectReasonDialog } from "../../components/reject-reason-dialog";
import ScreenerCard from "../../components/screener-card";
import { useToast } from "../../components/toast";
import { TrialEndingBanner } from "../../components/trial-ending-banner";
import ErrorAlert from "../../components/ui/error-alert";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import type { InboxSummary, ReplyNeededEmail } from "../../lib/inbox-summary";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { formatRelative } from "../../lib/text";
import { TIER_NAMES } from "../../lib/tiers";
import { toolLabelKey } from "../../lib/tool-labels";

interface PendingActionItem {
  id: string;
  conversationId: string;
  conversationTitle: string | null;
  status: "PENDING" | "REJECTED" | "EXECUTED" | "FAILED";
  toolName: string;
  toolArgs: string;
  preview?: string | null;
  targetLabel: string | null;
  reasoning: string | null;
  result: string | null;
  createdAt: string;
}

type StatusFilter = "pending" | "all";

// Which top-level surface /inbox is showing. Driven by the `?view=` search
// param so the choice is shareable and back-button friendly.
type SegmentView = "decisions" | "firewall";

function parseView(raw: string | null): SegmentView {
  return raw === "firewall" ? "firewall" : "decisions";
}

export default function InboxPage() {
  return (
    <AuthGuard>
      <HubHandoff>
        <CommandCenterView />
      </HubHandoff>
    </AuthGuard>
  );
}

function CommandCenterView() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>("pending");
  const [syncing, setSyncing] = useState(false);
  const [actionLoading, setActionLoading] = useState<
    Record<string, "approve" | "reject" | "snooze" | null>
  >({});
  // Action id awaiting the reject-with-reason dialog; null when closed.
  const [rejectTargetId, setRejectTargetId] = useState<string | null>(null);
  // Approving executes the action, which is Pro: a FREE user's 403 shows the notice.
  const [proGated, setProGated] = useState(false);
  const { toast } = useToast();
  const { t } = useT();

  // Top-level surface toggle ("Decisions" ⇄ "Lanes"). Read from
  // `?view=` so it's shareable and works with the back button; changing it
  // rewrites the URL rather than holding local state.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view = parseView(searchParams.get("view"));

  const setView = useCallback(
    (next: SegmentView) => {
      const params = new URLSearchParams(searchParams.toString());
      if (next === "decisions") {
        params.delete("view");
      } else {
        params.set("view", next);
      }
      const query = params.toString();
      router.push(query ? `${pathname}?${query}` : pathname);
    },
    [router, pathname, searchParams],
  );

  // Parallel fetch via useQueries. Each branch has independent loading
  // and error state so a flaky endpoint never blocks the other.
  const results = useQueries({
    queries: [
      {
        queryKey: [...queryKeys.inbox.pending(), filter] as const,
        // Poll as the real-time safety net (missed WS frames strand the queue).
        // 15s, not 30s: the WS mail-sync push is the fast path, but when it's
        // flaky in the field this is the worst-case latency a user waits.
        refetchInterval: 15_000,
        refetchOnWindowFocus: true,
        queryFn: async () => {
          const qs = filter === "all" ? "?status=all" : "";
          const data = await apiFetch<{ actions: PendingActionItem[] }>(
            `/api/chat/pending-actions${qs}`,
          );
          return Array.isArray(data.actions) ? data.actions : [];
        },
      },
      {
        queryKey: queryKeys.inbox.commitments(),
        queryFn: async () => {
          const data = await apiFetch<{ commitments: CommitmentItem[] }>(
            "/api/commitments?status=OPEN&limit=8",
          );
          return Array.isArray(data.commitments) ? data.commitments : [];
        },
      },
    ],
  });
  const [actionsQuery, commitmentsQuery] = results;
  const actions = actionsQuery.data ?? [];
  const commitments = commitmentsQuery.data ?? [];
  const loading = actionsQuery.isLoading || commitmentsQuery.isLoading;

  const load = useCallback(
    async (_statusFilter: StatusFilter) => {
      // Refresh must actually PULL new mail from Gmail, not just re-read the DB
      // the server already has. Trigger a server sync first, then refetch the
      // decision queue so freshly-classified mail shows up on demand — this is
      // the manual fast path when the real-time WS push didn't fire.
      setSyncing(true);
      try {
        const result = await apiFetch<{ error?: string }>("/api/email/sync", {
          method: "POST",
          body: JSON.stringify({ maxResults: 30 }),
        });
        // 200-with-{error} is the dead-token shape — surface it instead of
        // silently refreshing stale DB contents (2026-08-10 diagnosis).
        if (result?.error) {
          toast(
            t("inboxLegacy.toast.notConnected", { section: t("settings.nav.accounts") }),
            "error",
          );
        }
      } catch (err) {
        // Sync is best-effort; still refetch below so the queue reflects the DB.
        captureClientError(err, { scope: "inbox.refresh.sync" });
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.inbox.pending() }),
          queryClient.invalidateQueries({ queryKey: queryKeys.inbox.commitments() }),
        ]);
        setSyncing(false);
      }
    },
    [queryClient, toast, t],
  );

  useEffect(() => {
    if (actionsQuery.error) {
      captureClientError(actionsQuery.error, { scope: "inbox.load.actions" });
    }
    if (commitmentsQuery.error) {
      captureClientError(commitmentsQuery.error, { scope: "inbox.load.commitments" });
    }
    if (actionsQuery.error || commitmentsQuery.error) {
      setError(t("inboxLegacy.loadFailed"));
    } else {
      setError(null);
    }
  }, [actionsQuery.error, commitmentsQuery.error, t]);

  useEffect(() => {
    // Filter change retriggers the keyed query automatically; no-op here
    // intentionally kept so the existing `load(filter)` button still
    // works for refresh.
    void filter;
  }, [filter, load]);

  useEffect(() => {
    const handler = () => load(filter);
    window.addEventListener("conversations-updated", handler);
    return () => window.removeEventListener("conversations-updated", handler);
  }, [filter, load]);

  const handleApprove = async (actionId: string) => {
    if (actionLoading[actionId]) return;
    setActionLoading((prev) => ({ ...prev, [actionId]: "approve" }));
    setProGated(false);
    try {
      await apiFetch(`/api/chat/pending-actions/${actionId}/approve`, { method: "POST" });
      queryClient.setQueryData<PendingActionItem[]>(
        [...queryKeys.inbox.pending(), filter] as unknown as readonly unknown[],
        (prev) =>
          filter === "pending"
            ? (prev ?? []).filter((a) => a.id !== actionId)
            : (prev ?? []).map((a) => (a.id === actionId ? { ...a, status: "EXECUTED" } : a)),
      );
      toast(t("inboxLegacy.toast.approved"), "success");
    } catch (err) {
      if (isEntitlementRefusal(err)) {
        setProGated(true);
        return;
      }
      captureClientError(err, { scope: "inbox.approve", actionId });
      toast(t("inboxLegacy.toast.approveFailed"), "error");
    } finally {
      setActionLoading((prev) => ({ ...prev, [actionId]: null }));
    }
  };

  const handleReject = async (actionId: string, reason: string | null) => {
    if (actionLoading[actionId]) return;
    setActionLoading((prev) => ({ ...prev, [actionId]: "reject" }));
    try {
      await apiFetch(`/api/chat/pending-actions/${actionId}/reject`, {
        method: "POST",
        body: JSON.stringify(reason ? { reason } : {}),
      });
      queryClient.setQueryData<PendingActionItem[]>(
        [...queryKeys.inbox.pending(), filter] as unknown as readonly unknown[],
        (prev) =>
          filter === "pending"
            ? (prev ?? []).filter((a) => a.id !== actionId)
            : (prev ?? []).map((a) => (a.id === actionId ? { ...a, status: "REJECTED" } : a)),
      );
      toast(t("inboxLegacy.toast.rejected"), "success");
    } catch (err) {
      captureClientError(err, { scope: "inbox.reject", actionId });
      toast(t("inboxLegacy.toast.rejectFailed"), "error");
    } finally {
      setActionLoading((prev) => ({ ...prev, [actionId]: null }));
    }
  };

  const handleSnooze = async (actionId: string, hours = 1) => {
    if (actionLoading[actionId]) return;
    setActionLoading((prev) => ({ ...prev, [actionId]: "snooze" }));
    try {
      const snoozeUntil = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
      await apiFetch(`/api/chat/pending-actions/${actionId}/snooze`, {
        method: "POST",
        body: JSON.stringify({ snoozeUntil }),
      });
      // Drop the snoozed row from the current view in BOTH filters. The reject
      // handler's copy-pasted "set status REJECTED" branch mislabeled a snoozed
      // action as "Rejected" in the all-actions view until the next refetch.
      queryClient.setQueryData<PendingActionItem[]>(
        [...queryKeys.inbox.pending(), filter] as unknown as readonly unknown[],
        (prev) => (prev ?? []).filter((a) => a.id !== actionId),
      );
      toast(t("inboxLegacy.toast.snoozed", { hours: String(hours) }), "success");
    } catch (err) {
      captureClientError(err, { scope: "inbox.snooze", actionId });
      toast(t("inboxLegacy.toast.snoozeFailed"), "error");
    } finally {
      setActionLoading((prev) => ({ ...prev, [actionId]: null }));
    }
  };

  const pendingCount = actions.filter((a) => a.status === "PENDING").length;
  // Approve/skip/snooze mutate the queue with only a transient toast; this
  // polite live region announces the new waiting count to screen readers so
  // the list change isn't silent (WCAG 4.1.3). Re-derives from query data
  // after each optimistic update.
  const queueAnnouncement =
    pendingCount === 1
      ? t("inboxLegacy.waiting.one")
      : t("inboxLegacy.waiting.many", { count: String(pendingCount) });

  return (
    <>
      <p aria-live="polite" className="sr-only">
        {queueAnnouncement}
      </p>

      {/* Pro moments above both surfaces: the Free daily AI allowance used up
          (paid-launch B1, once a day) or the Pro trial ending (B5). Never both:
          a trialing user is entitled. The frame collapses when neither renders. */}
      <div className="mx-auto w-full max-w-6xl px-4 pt-3 empty:hidden md:pt-6">
        <AiAllowanceBanner />
        <TrialEndingBanner />
      </div>

      {view === "firewall" ? (
        <>
          {/* Top-level surface toggle stays above the board so users can
              always switch back to the decision queue. */}
          <div className="mx-auto w-full max-w-6xl px-4 pt-3 md:pt-6">
            <SegmentControl view={view} onSelect={setView} />
          </div>
          <FirewallBoard />
        </>
      ) : (
        <DecisionsBody
          actions={actions}
          commitments={commitments}
          pendingCount={pendingCount}
          filter={filter}
          setFilter={setFilter}
          loading={loading || syncing}
          error={error}
          proGated={proGated}
          view={view}
          onSelectView={setView}
          actionLoading={actionLoading}
          onRefresh={() => load(filter)}
          onApprove={handleApprove}
          onOpenReject={setRejectTargetId}
          onSnooze={(id) => handleSnooze(id, 1)}
        />
      )}

      <RejectReasonDialog
        open={rejectTargetId !== null}
        onCancel={() => setRejectTargetId(null)}
        onReject={(reason) => {
          const id = rejectTargetId;
          setRejectTargetId(null);
          if (id) void handleReject(id, reason);
        }}
      />
    </>
  );
}

// ─── Segment control ──────────────────────────────────────────────────────
//
// Same role="group" + aria-pressed toggle-button pattern as the FilterTab
// below, styled to match. Drives the top-level surface via `?view=`.

function SegmentControl({
  view,
  onSelect,
}: {
  view: SegmentView;
  onSelect: (next: SegmentView) => void;
}) {
  const { t } = useT();
  return (
    <div
      role="group"
      aria-label={t("inboxLegacy.segment.label")}
      className="mb-4 inline-flex items-center gap-1 rounded-control border border-line/70 bg-surface-panel/60 p-1 shadow-[0_1px_2px_rgba(15,23,42,0.04)] backdrop-blur"
    >
      <FilterTab
        active={view === "decisions"}
        label={t("inbox.decisions")}
        onClick={() => onSelect("decisions")}
      />
      <FilterTab
        active={view === "firewall"}
        label={t("inboxLegacy.segment.lanes")}
        onClick={() => onSelect("firewall")}
      />
    </div>
  );
}

// ─── Decisions body ─────────────────────────────────────────────────────────
//
// The approval-queue surface (mobile + desktop layouts). Extracted verbatim
// from CommandCenterView's original render so the firewall view can sit
// alongside it under the same segment toggle. Data + handlers are lifted in
// as props; the fetch/optimistic-update logic stays in CommandCenterView.

function DecisionsBody({
  actions,
  commitments,
  pendingCount,
  filter,
  setFilter,
  loading,
  error,
  proGated,
  view,
  onSelectView,
  actionLoading,
  onRefresh,
  onApprove,
  onOpenReject,
  onSnooze,
}: {
  actions: PendingActionItem[];
  commitments: CommitmentItem[];
  pendingCount: number;
  filter: StatusFilter;
  setFilter: (f: StatusFilter) => void;
  loading: boolean;
  error: string | null;
  proGated: boolean;
  view: SegmentView;
  onSelectView: (next: SegmentView) => void;
  actionLoading: Record<string, "approve" | "reject" | "snooze" | null>;
  onRefresh: () => void;
  onApprove: (id: string) => void;
  onOpenReject: (id: string) => void;
  onSnooze: (id: string) => void;
}) {
  const { t } = useT();
  return (
    <>
      {/* MOBILE — purpose-built native screen (desktop layout untouched below) */}
      <div className="px-4 pb-8 pt-3 md:hidden">
        <SegmentControl view={view} onSelect={onSelectView} />
        <OnboardingHint />
        {/* The screener is a decision queue, and this screen IS the mobile
            decision queue — mounting it only on desktop would hide the feature
            from half the surface. */}
        <ScreenerCard />
        <PmfCard />
        <MobileDecisionQueue
          actions={actions}
          commitments={commitments}
          pendingCount={pendingCount}
          filter={filter}
          setFilter={setFilter}
          loading={loading}
          onRefresh={onRefresh}
          actionLoading={actionLoading}
          onApprove={onApprove}
          onReject={onOpenReject}
          onSnooze={onSnooze}
        />
      </div>

      {/* DESKTOP — command center: greeting header, then the surface toolbar,
          then a grid dense with real content (decisions, today, commitments,
          reply rail, briefing). */}
      <div className="mx-auto hidden w-full max-w-6xl px-4 py-6 md:block md:py-8">
        {/* Flat flagship header on the canvas — no boxed hero. */}
        <header className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-role-page text-ink">
              <Greeting />
            </h1>
            <p className="mt-2 text-role-body text-ink-mid">
              <span className="text-ink-dim">{formatToday()}</span>
              <span className="mx-1.5 text-slate-300">·</span>
              {pendingCount > 0 ? (
                <>
                  <span className="font-medium text-ink-soft">{pendingCount}</span>
                  {pendingCount === 1 ? " decision waiting" : " decisions waiting"}
                </>
              ) : commitments.length > 0 ? (
                `${commitments.length} commitment${commitments.length !== 1 ? "s" : ""} tracked`
              ) : (
                t("inbox.allClear")
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh"
              title="Refresh"
              className="ease-strong inline-flex h-9 w-9 items-center justify-center rounded-control border border-line bg-surface-panel/70 text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50"
            >
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={loading ? "animate-spin" : ""}
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
            </button>
            <Link
              href="/inbox/receipt"
              className="ease-strong inline-flex h-9 items-center rounded-control border border-line bg-surface-panel/70 px-3 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97]"
            >
              Today's receipt
            </Link>
          </div>
        </header>

        {/* Surface toolbar — segment sits directly under the header, not adrift. */}
        <SegmentControl view={view} onSelect={onSelectView} />

        <OnboardingHint />

        {/* Real-data stat tiles — command-center density between the toolbar
            and the grid. Counts come from the queries already on this page
            (plus the shared reply-needed/summary caches); never estimated. */}
        <SignalStrip
          pendingCount={pendingCount}
          commitmentCount={commitments.length}
          countsLoading={loading}
          onPendingClick={() => setFilter("pending")}
        />

        {error && <ErrorAlert className="mb-4">{error}</ErrorAlert>}
        {proGated && <ProFeatureNotice className="mb-4" />}

        {/* 2-column grid — decisions fill the wide column, reply rail on the right. */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* ── LEFT: decision queue panel ── */}
          <section aria-label="Approval queue" className="min-w-0">
            {loading && actions.length === 0 && (
              <div className="space-y-2 rounded-card border border-line bg-surface-raised p-4">
                <div className="h-20 animate-pulse rounded-control bg-surface-hover" />
                <div className="h-20 animate-pulse rounded-control bg-surface-hover" />
              </div>
            )}

            {!loading && actions.length === 0 && (
              <div className="space-y-5">
                <HonestEmptyState commitmentCount={commitments.length} />
                {/* With nothing to approve, today's REAL work — mail waiting on
                    you — takes the main stage instead of hiding in the rail. */}
                <ReplyNeededPanel hero />
              </div>
            )}

            {/* Today's real substance below the queue: Top-3 attention + TODAY
                calendar/tasks, then open commitments — the command-center core. */}
            {actions.length > 0 && (
              <div className="panel-elevated mb-5 overflow-hidden rounded-card border border-line/70 bg-surface-panel">
                <div className="flex items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <h2 className="text-role-head text-ink">Decisions</h2>
                    {pendingCount > 0 && (
                      <span className="rounded-chip bg-amber-500/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-state-warn-ink ring-1 ring-inset ring-amber-500/20">
                        {pendingCount} pending
                      </span>
                    )}
                  </div>
                  <div
                    role="group"
                    aria-label="Filter decisions"
                    className="flex items-center gap-1 rounded-control border border-line/70 bg-surface-panel/60 p-1 shadow-[0_1px_2px_rgba(15,23,42,0.04)] backdrop-blur"
                  >
                    <FilterTab
                      active={filter === "pending"}
                      label={`Pending${pendingCount ? ` (${pendingCount})` : ""}`}
                      onClick={() => setFilter("pending")}
                    />
                    <FilterTab
                      active={filter === "all"}
                      label="All"
                      onClick={() => setFilter("all")}
                    />
                  </div>
                </div>
                <ul className="divide-y divide-line-soft">
                  {actions.map((action) => (
                    <li key={action.id}>
                      <ActionCard
                        action={action}
                        loading={actionLoading[action.id] ?? null}
                        onApprove={() => onApprove(action.id)}
                        onReject={() => onOpenReject(action.id)}
                        onSnooze={() => onSnooze(action.id)}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <ScreenerCard />
            <PmfCard />
            <CommandCenterSummary />
            <CommitmentsPanel commitments={commitments} />
          </section>

          <div className="space-y-4">
            {(loading || actions.length > 0) && <ReplyNeededPanel />}
            <BriefingCard />
            <QuickLinksPanel />
          </div>
        </div>
      </div>
    </>
  );
}

// ─── Greeting + date (command-center warmth, real clock + real name) ────────

function Greeting() {
  const { user } = useAuth();
  const hour = new Date().getHours();
  const timeOfDay =
    hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  // Display type stays English-only: the serif italic accent lives on the
  // time-of-day word. A non-Latin name (한글) has no italic serif variant and
  // read as broken typography (founder 2026-07-22), so names only render when
  // they are plain Latin.
  const raw = user?.name?.trim().split(/\s+/)[0] ?? "";
  const first = /^[A-Za-z][A-Za-z.'-]*$/.test(raw) ? raw : null;
  return (
    <>
      Good <span className="font-serif italic tracking-tight">{timeOfDay}</span>
      {first ? `, ${first}` : ""}
    </>
  );
}

function formatToday(): string {
  return new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

// ─── Commitments panel (read surface — actions live on desktop/native) ─────

const COMMITMENT_KIND_LABEL: Record<CommitmentItem["kind"], string> = {
  DELIVERABLE: "Deliverable",
  FOLLOW_UP: "Follow-up",
  DECISION: "Decision",
  MEETING: "Meeting",
  REVIEW: "Review",
};

// Only surface extractions the judge is confident about — low-confidence rows
// were exactly the ones that read as meaningless AI fragments on the home
// (an automated appointment notice shown as "waiting on", reply-draft phrases
// shown as promises). Below this bar they stay on the record but off the home.
const COMMITMENT_MIN_CONFIDENCE = 0.7;
const COMMITMENT_MAX_VISIBLE = 6;

function CommitmentsPanel({ commitments }: { commitments: CommitmentItem[] }) {
  const visible = commitments
    .filter((c) => c.confidence >= COMMITMENT_MIN_CONFIDENCE)
    .slice(0, COMMITMENT_MAX_VISIBLE);
  if (visible.length === 0) return null;
  return (
    <section
      id="open-commitments"
      aria-label="Commitments"
      className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel"
    >
      <div className="border-b border-line-soft px-4 py-3">
        <div className="flex items-center justify-between">
          <h2 className="text-role-head text-ink">Commitments</h2>
          <span className="rounded-chip bg-accent-dim px-1.5 py-0.5 text-role-caption font-bold tabular-nums text-accent-deeper">
            {visible.length}
          </span>
        </div>
        {/* Plain-language legend — without it the extracted sentences read as
            unexplained AI output ("뭔지 모르겠고", founder 2026-07-22). */}
        <p className="mt-1 text-role-caption leading-4 text-ink-dim">
          Promises Klorn spotted in your mail — <span className="text-accent-deep">Waiting on</span>{" "}
          = they promised you, <span className="text-state-warn-ink">I owe</span> = you promised
          them.
        </p>
      </div>
      <ul className="divide-y divide-line-soft">
        {visible.map((c) => {
          const iOwe = c.owner === "USER";
          return (
            <li key={c.id} className="row-wash relative">
              {iOwe && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-0 h-full w-[3px] bg-amber-400"
                />
              )}
              <div className="flex items-start gap-2.5 px-4 py-2.5 pl-5">
                <span
                  className={`mt-0.5 shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ring-1 ring-inset ${
                    iOwe
                      ? "bg-amber-500/10 text-state-warn-ink ring-amber-500/20"
                      : "bg-accent/10 text-accent-deeper ring-accent/20"
                  }`}
                >
                  {iOwe ? "I owe" : "Waiting on"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-1 text-role-label font-medium text-ink-strong">
                    “{c.title}”
                  </p>
                  {c.description && (
                    <p className="mt-0.5 line-clamp-1 text-role-caption text-ink-mid">
                      {c.description}
                    </p>
                  )}
                  <p className="mt-0.5 text-role-caption text-ink-dim">
                    {COMMITMENT_KIND_LABEL[c.kind]}
                    {c.dueText ? ` · due ${c.dueText}` : ""}
                    <span className="text-slate-300"> · </span>
                    {formatRelative(c.createdAt)}
                  </p>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ─── Honest empty state ────────────────────────────────────────────────────

function HonestEmptyState({ commitmentCount }: { commitmentCount: number }) {
  const { t } = useT();
  // Compact "quiet instrument" moment, not a page-filling void: the K mark +
  // one calm line says "watching, nothing for you" at a glance.
  return (
    <div className="panel-elevated flex items-center gap-4 rounded-card border border-line/70 bg-surface-panel px-5 py-4">
      <span className="relative shrink-0">
        <img src="/brand/mark.svg?v=matte2" alt="" className="h-9 w-9" />
        <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 ring-2 ring-white">
          <svg
            aria-hidden="true"
            width="9"
            height="9"
            viewBox="0 0 24 24"
            fill="none"
            stroke="white"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-role-body font-semibold text-ink">{t("inbox.allClear")}</p>
        <p className="mt-0.5 truncate text-role-caption text-ink-dim">
          {commitmentCount > 0
            ? `Klorn is watching your mail and calendar — ${commitmentCount} commitment${commitmentCount === 1 ? "" : "s"} tracked in the background.`
            : t("inbox.emptyBody")}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Link
          href="/inbox/firewall"
          className="ease-strong inline-flex min-h-9 items-center justify-center rounded-control border border-line bg-surface-panel/70 px-3.5 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97]"
        >
          {t("inboxLegacy.segment.lanes")}
        </Link>
        <Link
          href="/email"
          className="ease-strong inline-flex min-h-9 items-center justify-center rounded-control border border-line bg-surface-panel/70 px-3.5 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97]"
        >
          {t("inbox.openMail")}
        </Link>
      </div>
    </div>
  );
}

// ─── Onboarding hint ──────────────────────────────────────────────────────
//
// Founder dogfood found that new users land on /inbox without knowing what
// the product is or where to click first. This banner shows the core
// destinations once (the "connect mail" step only while no mail source is
// connected) and stays dismissed in localStorage thereafter.

const ONBOARDING_STORAGE_KEY = "klorn.inbox.onboarding.v1.dismissed";

function OnboardingHint() {
  const { t } = useT();
  const { hasMailSource } = useAuth();
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  // On phones the full 4-step tour eats the whole first fold, burying the
  // decision queue. Collapse it to a single title line by default on mobile
  // (expandable on tap); desktop always shows the full list.
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1");
    } catch {
      setDismissed(true);
    }
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    } catch {
      // localStorage unavailable; banner stays dismissed for this session only
    }
  };

  if (dismissed !== false) return null;

  // Only tell the user to connect mail when we know nothing is connected:
  // most users connected Google during onboarding, and `null` (still
  // loading / unknown) must not flash a stale instruction either.
  const needsMailSource = hasMailSource === false;
  const linkClass = "font-medium text-accent-deep hover:text-accent-deeper";

  return (
    <>
      {/* DESKTOP — one-line compact strip; the tour never outweighs the queue. */}
      <div className="mb-4 hidden items-center gap-3 rounded-control border border-line/60 bg-surface-panel/50 px-3 py-1.5 text-role-caption md:flex">
        <p className="min-w-0 flex-1 truncate text-role-caption text-ink-mid">
          <span className="font-semibold text-accent-deeper">{t("inbox.tourTitle")}</span>
          <span className="mx-1.5 text-slate-300">·</span>
          {t("inbox.tour.lead")}{" "}
          <Link href="/inbox/firewall" className={linkClass}>
            {t("inbox.tour.firewallLink")}
          </Link>
          {needsMailSource && (
            <>
              <span className="mx-1.5 text-slate-300">·</span>
              <Link href="/settings/accounts" className={linkClass}>
                {t("inbox.tour.connectLink")}
              </Link>
            </>
          )}
          <span className="mx-1.5 text-slate-300">·</span>
          <Link href="/inbox/receipt" className={linkClass}>
            {t("inbox.tour.receiptLink")}
          </Link>
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("inbox.tour.dismissAria")}
          className="ease-strong flex h-6 w-6 shrink-0 items-center justify-center rounded-chip text-ink-dim transition duration-150 hover:bg-accent-dim hover:text-ink-soft active:scale-[0.97]"
        >
          <svg
            aria-hidden="true"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* MOBILE — collapsed title line, expandable on tap (unchanged behavior). */}
      <div className="mb-3 text-role-body md:hidden">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <p className="text-role-caption font-medium text-ink-dim">{t("inbox.tourTitle")}</p>
            <ol
              className={`${expanded ? "block" : "hidden"} list-inside list-decimal space-y-1 text-role-meta leading-5 text-ink-mid`}
            >
              <li>
                <span className="text-ink">{t("inbox.tour.queueLabel")}</span> —{" "}
                {t("inbox.tour.queueBody")}
              </li>
              <li>
                <Link href="/inbox/firewall" className="text-accent-deep hover:text-accent-deeper">
                  {t("inbox.tour.firewallLink")}
                </Link>{" "}
                — {t("inbox.tour.firewallBody", { lanes: TIER_NAMES })}
              </li>
              {needsMailSource && (
                <li>
                  <Link
                    href="/settings/accounts"
                    className="text-accent-deep hover:text-accent-deeper"
                  >
                    {t("inbox.tour.connectLink")}
                  </Link>{" "}
                  — {t("inbox.tour.connectBody")}
                </li>
              )}
              <li>
                <Link href="/inbox/receipt" className="text-accent-deep hover:text-accent-deeper">
                  {t("inbox.tour.receiptLink")}
                </Link>{" "}
                — {t("inbox.tour.receiptBody")}
              </li>
            </ol>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="rounded-chip border border-line px-2.5 py-1 text-role-caption text-ink-mid transition hover:border-line-strong hover:text-ink"
            >
              {expanded ? t("inbox.tour.hide") : t("inbox.tour.show")}
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="rounded-chip border border-line px-2.5 py-1 text-role-caption text-ink-mid transition hover:border-line-strong hover:text-ink"
            >
              {t("inbox.tour.dismiss")}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// ─── Stat tiles (desktop density row) ──────────────────────────────────────
//
// Four real-data counters between the surface toolbar and the grid. Pending
// and commitments reuse the page's own query results; reply-needed shares one
// cache entry with ReplyNeededPanel (same queryKey, so the tile and the rail
// never double-fetch); today's events is a light 60s-cached read of
// /api/inbox/summary that leaves CommandCenterSummary untouched.

const replyNeededQueryKey = [...queryKeys.inbox.all, "reply-needed"] as const;

/** Shared fetch behind both the Reply Needed rail and its stat tile. */
function useReplyNeeded() {
  return useQuery({
    queryKey: replyNeededQueryKey,
    retry: false,
    queryFn: async () => {
      const data = await apiFetch<{ emails: ReplyNeededEmail[] }>("/api/inbox/reply-needed");
      return Array.isArray(data.emails) ? data.emails : [];
    },
  });
}

/** Today's event count from the summary endpoint (tile-only consumer). */
function useTodayEventCount() {
  return useQuery({
    queryKey: queryKeys.inbox.summary(),
    staleTime: 60_000,
    // One retry: with retry:false a single slow/failed summary call froze the
    // tile at "—" for the whole session (observed on the founder's screen).
    retry: 1,
    queryFn: async () => {
      const summary = await apiFetch<InboxSummary>("/api/inbox/summary");
      return Array.isArray(summary?.today?.events) ? summary.today.events.length : 0;
    },
  });
}

// One integrated signal strip instead of four templated stat cards — the
// numbers speak Klorn's tier-dot language (no generic icon chips), divided by
// hairlines inside a single sheet so the row reads as an instrument, not an
// admin-dashboard template.
interface SignalCell {
  label: string;
  /** Real count, or null while the source is still loading (renders "—"). */
  value: number | null;
  dot: string;
  href?: string;
  onClick?: () => void;
}

function SignalStrip({
  pendingCount,
  commitmentCount,
  countsLoading,
  onPendingClick,
}: {
  pendingCount: number;
  commitmentCount: number;
  countsLoading: boolean;
  onPendingClick: () => void;
}) {
  const { t } = useT();
  const replyQuery = useReplyNeeded();
  const eventsQuery = useTodayEventCount();

  // Show "—" only while a count is genuinely unknown; once a real number is
  // on screen a background refresh never blanks it out.
  const pendingValue = countsLoading && pendingCount === 0 ? null : pendingCount;
  const commitmentValue = countsLoading && commitmentCount === 0 ? null : commitmentCount;

  const scrollToCommitments = () => {
    document
      .getElementById("open-commitments")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const cells: SignalCell[] = [
    {
      label: t("inboxLegacy.stat.pending"),
      value: pendingValue,
      dot: "bg-amber-500",
      onClick: onPendingClick,
    },
    {
      label: t("inboxLegacy.stat.commitments"),
      value: commitmentValue,
      dot: "bg-accent",
      onClick: scrollToCommitments,
    },
    {
      label: t("inboxLegacy.stat.needsReply"),
      value: replyQuery.data?.length ?? null,
      dot: "bg-violet-500",
      href: "/email",
    },
    {
      label: t("inboxLegacy.stat.events"),
      value: eventsQuery.data ?? null,
      dot: "bg-emerald-500",
      href: "/calendar",
    },
  ];

  const cellClass =
    "ease-strong group flex flex-1 flex-col gap-1.5 px-5 py-4 text-left transition duration-150 hover:bg-surface-raised/70 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

  return (
    <div className="panel-elevated mb-5 flex divide-x divide-line-soft overflow-hidden rounded-card border border-line/70 bg-surface-panel">
      {cells.map((cell) => {
        const inner = (
          <>
            <span className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${cell.dot}`} />
              <span className="truncate text-role-caption font-semibold uppercase tracking-wider text-ink-dim transition group-hover:text-ink-mid">
                {cell.label}
              </span>
            </span>
            <span className="text-role-title leading-none tabular-nums text-ink">
              {cell.value ?? "—"}
            </span>
          </>
        );
        if (cell.href) {
          return (
            <Link key={cell.label} href={cell.href} className={cellClass}>
              {inner}
            </Link>
          );
        }
        return (
          <button key={cell.label} type="button" onClick={cell.onClick} className={cellClass}>
            {inner}
          </button>
        );
      })}
    </div>
  );
}

// ─── Reply Needed panel ────────────────────────────────────────────────────

function ReplyNeededPanel({ hero = false }: { hero?: boolean }) {
  // Shares one cache entry with the "Needs reply" stat tile (same queryKey),
  // so both surfaces read a single fetch. Errors resolve to an empty list —
  // the panel simply stays hidden, matching the previous behavior.
  const { t } = useT();
  const { data, isLoading } = useReplyNeeded();
  const emails = data ?? [];

  if (isLoading) {
    return (
      <div className="rounded-card border border-line bg-surface-raised p-4">
        <div className="h-6 w-24 animate-pulse rounded bg-surface-hover" />
        <div className="mt-3 space-y-2">
          <div className="h-12 animate-pulse rounded-control bg-surface-hover" />
          <div className="h-12 animate-pulse rounded-control bg-surface-hover" />
        </div>
      </div>
    );
  }

  if (emails.length === 0) return null;

  return (
    <section
      className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel"
      aria-label="Reply needed"
    >
      <div className="flex items-center justify-between border-b border-line-soft px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-role-head text-ink">Reply Needed</h2>
          <span className="rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-semibold tabular-nums text-accent-deeper ring-1 ring-inset ring-accent/20">
            {emails.length}
          </span>
        </div>
      </div>
      <ul className="divide-y divide-line-soft">
        {emails.map((email) => {
          const fromName = formatFrom(email.from);
          return (
            <li key={email.id} className="row-wash">
              <Link
                href="/email"
                className={`flex items-start gap-3 px-4 ${hero ? "gap-3.5 py-3.5" : "py-3"}`}
              >
                <span
                  aria-hidden="true"
                  className={`avatar-ring mt-0.5 flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br font-semibold text-white ${
                    hero ? "h-9 w-9 text-role-label" : "h-8 w-8 text-role-caption"
                  } ${avatarGradient(fromName)}`}
                >
                  {senderInitials(fromName)}
                </span>
                {/* No confidence badge here: the reply-needed signal is mostly
                    rule-based, so every row carried the same rounded number —
                    eight identical "85%" chips read as generated noise, not
                    information. Sender + reason carry the real signal. */}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span
                      className={`min-w-0 flex-1 truncate font-medium text-ink ${hero ? "text-role-label" : "text-role-caption"}`}
                    >
                      {email.subject || "(no subject)"}
                    </span>
                    {hero && (
                      <time className="shrink-0 text-role-caption tabular-nums text-ink-dim">
                        {formatRelative(email.receivedAt)}
                      </time>
                    )}
                  </span>
                  {hero && email.snippet && (
                    <span className="mt-0.5 line-clamp-1 block text-role-caption leading-5 text-ink-dim">
                      {email.snippet}
                    </span>
                  )}
                  <span className="mt-0.5 block truncate text-role-caption text-ink-dim">
                    {fromName}
                    {email.needsReplyReason && (
                      <>
                        {" "}
                        <span className="text-slate-300">·</span>{" "}
                        {humanizeReplyReason(email.needsReplyReason, t)}
                      </>
                    )}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="flex justify-end border-t border-line-soft px-4 py-2.5">
        <Link
          href="/email"
          className="text-role-caption font-medium text-accent-deep transition duration-150 hover:text-accent-deeper"
        >
          Open mail →
        </Link>
      </div>
    </section>
  );
}

function formatFrom(from: string): string {
  const match = from.match(/^([^<]+)\s*</);
  if (match) return match[1].trim();
  return from;
}

// Monogram avatar helpers — local copy of the email page pattern (recognition
// over decoration; deterministic gradient per sender).
const AVATAR_GRADIENTS = [
  "from-accent-light to-blue-500",
  "from-teal-400 to-emerald-500",
  "from-indigo-500 to-violet-600",
  "from-amber-400 to-orange-500",
  "from-rose-400 to-pink-500",
  "from-cyan-400 to-sky-600",
  "from-slate-600 to-slate-800",
];

function avatarGradient(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

function senderInitials(name: string): string {
  const words = name
    .replace(/["'()[\]]/g, "")
    .split(/[\s·|,]+/)
    .filter(Boolean);
  if (words.length === 0) return "@";
  return words
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

// The backend's needsReplyReason is a snake_case enum (e.g. "action_items_present").
// Never show the raw code to the user — map known ones and humanize the rest.
const REPLY_REASON_KEYS: Record<string, string> = {
  action_items_present: "inboxLegacy.reason.actionItems",
  question_asked: "inboxLegacy.reason.question",
  direct_request: "inboxLegacy.reason.directRequest",
  deadline_mentioned: "inboxLegacy.reason.deadline",
  awaiting_response: "inboxLegacy.reason.awaiting",
  meeting_request: "inboxLegacy.reason.meeting",
  follow_up_needed: "inboxLegacy.reason.followUp",
};

function humanizeReplyReason(reason: string, t: (key: string) => string): string {
  const key = REPLY_REASON_KEYS[reason];
  if (key) return t(key);
  return reason.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

// ─── Quick links panel ─────────────────────────────────────────────────────

function QuickLinksPanel() {
  const { t } = useT();
  // Trimmed to the two destinations Stadium-mode users actually reach for
  // from /inbox: today's receipt and the morning briefing. Agent timeline
  // and the chat root live one click away through the sidebar nav already.
  const links = [
    { href: "/inbox/firewall", label: t("inboxLegacy.segment.lanes") },
    { href: "/inbox/receipt", label: "Today's receipt" },
    { href: "/briefing", label: "Full briefing" },
  ] as const;

  return (
    <nav className="flex flex-wrap gap-1.5">
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className="ease-strong inline-flex items-center gap-1 rounded-control border border-line bg-surface-panel/70 px-2.5 py-1.5 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97]"
        >
          {link.label}
          <span className="text-ink-mid">→</span>
        </Link>
      ))}
    </nav>
  );
}

// ─── Filter tab ────────────────────────────────────────────────────────────

function FilterTab({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`ease-strong rounded-chip px-3 py-1.5 text-role-caption transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        active
          ? "seg-active bg-surface-panel font-semibold text-ink"
          : "text-ink-mid hover:bg-surface-panel/70 hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}

// ─── Action card ───────────────────────────────────────────────────────────
//
// Stadium hero: one decision center stage. The card answers three questions
// in one glance — "what is it", "why it matters", "what do I do" — without
// the three-column dashboard noise of the previous design. Email bodies and
// other heavy context drop into a single disclosure so the default view
// stays a calm headline + one paragraph + three buttons.

function ActionCard({
  action,
  loading,
  onApprove,
  onReject,
  onSnooze,
}: {
  action: PendingActionItem;
  loading: "approve" | "reject" | "snooze" | null;
  onApprove: () => void;
  onReject: () => void;
  onSnooze: () => void;
}) {
  const { t } = useT();
  const toolName = action.toolName || "prepared_action";
  const toolArgs = action.toolArgs || "{}";
  const emailPreview = toolName === "send_email" ? buildEmailPreview(toolArgs) : null;
  const toolPreview = buildPreview(toolName, toolArgs, action.targetLabel);
  const reasoning = splitReasoning(action.reasoning);
  const isPending = action.status === "PENDING";
  const risk = riskForTool(toolName);

  // Hero subject: the most user-meaningful single line we have. Email
  // subject beats conversation title beats the per-tool preview beats a
  // humanised tool name. We never fall back to the literal "prepared_action".
  const heroSubject =
    emailPreview?.subject || action.conversationTitle || toolPreview || t(toolLabelKey(toolName));

  // Single-paragraph context. Prefer the AI's "judgment" framing because
  // that's the why-it-matters. Situation is a weaker fallback.
  const context = reasoning.judgment || reasoning.situation || action.reasoning;

  // Show the thread hint only if it isn't already in the hero (which would
  // duplicate text when conversationTitle was promoted to the subject).
  const showThreadHint = action.conversationTitle && action.conversationTitle !== heroSubject;

  return (
    <article className="row-wash relative">
      {/* Status accent bar: high risk = rose; any other pending decision = sky. */}
      {(risk === "high" || isPending) && (
        <span
          aria-hidden="true"
          className={`absolute left-0 top-0 h-full w-[3px] ${
            risk === "high" ? "bg-gradient-to-b from-rose-400 to-rose-500" : "bg-accent-light"
          }`}
        />
      )}
      {/* Top meta — just badges + relative time. No "Decision card" eyebrow,
          since the entire card already is one. */}
      <div className="flex items-center justify-between gap-2 px-5 pt-4">
        <div className="flex items-center gap-2">
          <RiskBadge risk={risk} />
          {!isPending && <StatusBadge status={action.status} />}
        </div>
        <span className="text-role-caption tabular-nums text-ink-dim">
          {formatRelative(action.createdAt)}
        </span>
      </div>

      {/* Hero subject */}
      <div className="px-5 pb-1 pt-3">
        <h3 className="break-words text-role-title leading-tight tracking-tight text-ink">
          {heroSubject}
        </h3>
        {showThreadHint && (
          <p className="mt-1.5 truncate text-role-caption text-ink-mid">
            Thread: {action.conversationTitle}
          </p>
        )}
      </div>

      {/* Context paragraph */}
      {context && (
        <p className="px-5 pb-4 pt-2 text-role-body leading-relaxed text-ink-mid line-clamp-3">
          {context}
        </p>
      )}

      {/* Outbound email body — shown INLINE, not collapsed. Approving a
          send_email dispatches real mail, so the user must see the full body
          before "Act now" rather than opting in to expand a disclosure. */}
      {emailPreview && (
        <div className="mx-5 mb-4 rounded-control border border-line bg-surface-raised">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-line px-3 py-2">
            <span className="font-mono text-role-caption uppercase tracking-[0.14em] text-accent-deep">
              Email to send
            </span>
            <span className="text-role-caption text-ink-dim">To: {emailPreview.to}</span>
          </div>
          <div className="space-y-2 px-3 py-3">
            <p className="break-words text-role-caption text-ink-mid">
              Subject: {emailPreview.subject}
            </p>
            {emailPreview.body && (
              <p className="whitespace-pre-wrap text-role-caption leading-relaxed text-ink-mid">
                {emailPreview.body}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Action band */}
      {isPending && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line-soft bg-surface-raised/60 px-5 py-3">
          <button
            type="button"
            onClick={onApprove}
            disabled={!!loading}
            className="glow-primary ease-strong inline-flex min-h-11 min-w-[120px] items-center justify-center gap-1.5 rounded-control bg-accent-solid px-5 text-role-label font-semibold text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading === "approve" ? (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            ) : (
              "Act now"
            )}
          </button>
          <button
            type="button"
            onClick={onReject}
            disabled={!!loading}
            className="ease-strong inline-flex min-h-11 min-w-[80px] items-center justify-center gap-1.5 rounded-control border border-line bg-surface-panel/70 px-4 text-role-label text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading === "reject" ? (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-400/30 border-t-slate-600" />
            ) : (
              "Skip"
            )}
          </button>
          <button
            type="button"
            onClick={onSnooze}
            disabled={!!loading}
            title="Remind me in 1 hour"
            className="ease-strong inline-flex min-h-11 items-center justify-center gap-1 rounded-control px-3 text-role-caption text-ink-dim transition duration-150 hover:bg-state-info-bg hover:text-accent-deeper active:scale-[0.97] disabled:opacity-50"
          >
            {loading === "snooze" ? (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-400/30 border-t-slate-500" />
            ) : (
              "Snooze 1h"
            )}
          </button>
        </div>
      )}

      {!isPending && action.result && (
        <div className="border-t border-line-soft bg-surface-raised/60 px-5 py-3">
          <p className="truncate text-role-caption text-ink-dim">{action.result}</p>
        </div>
      )}
    </article>
  );
}

function RiskBadge({ risk }: { risk: "low" | "medium" | "high" }) {
  const { t } = useT();
  const map = {
    low: {
      label: t("inboxLegacy.risk.low"),
      className: "bg-emerald-500/10 text-state-ok-ink ring-1 ring-inset ring-emerald-500/20",
    },
    medium: {
      label: t("inboxLegacy.risk.medium"),
      className: "bg-amber-500/10 text-state-warn-ink ring-1 ring-inset ring-amber-500/20",
    },
    high: {
      label: t("inboxLegacy.risk.high"),
      className: "bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20",
    },
  }[risk];

  return (
    <span
      className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${map.className}`}
    >
      {map.label}
    </span>
  );
}

function riskForTool(toolName: string): "low" | "medium" | "high" {
  if (toolName.startsWith("delete_") || toolName === "archive_email") return "high";
  if (
    toolName === "send_email" ||
    toolName === "create_event" ||
    toolName === "create_contact" ||
    toolName === "update_contact"
  ) {
    return "medium";
  }
  return "low";
}

function splitReasoning(reasoning: string | null): {
  situation: string | null;
  judgment: string | null;
  proposal: string | null;
} {
  if (!reasoning) return { situation: null, judgment: null, proposal: null };

  const read = (label: "Situation" | "Judgment" | "Proposal"): string | null => {
    const labels = ["Situation", "Judgment", "Proposal"].filter((item) => item !== label).join("|");
    const match = reasoning.match(
      new RegExp(
        `(?:📋|💡|✅)?\\s*${label}\\s*[:：]\\s*([\\s\\S]*?)(?=(?:📋|💡|✅)?\\s*(?:${labels})\\s*[:：]|$)`,
      ),
    );
    return match?.[1]?.trim() || null;
  };

  const situation = read("Situation");
  const judgment = read("Judgment");
  const proposal = read("Proposal");
  if (situation || judgment || proposal) return { situation, judgment, proposal };

  return { situation: null, judgment: reasoning.trim(), proposal: null };
}

function StatusBadge({ status }: { status: PendingActionItem["status"] }) {
  const map: Record<PendingActionItem["status"], { label: string; className: string }> = {
    PENDING: {
      label: "Pending",
      className: "bg-amber-500/10 text-state-warn-ink ring-1 ring-inset ring-amber-500/20",
    },
    EXECUTED: {
      label: "Done",
      className: "bg-emerald-500/10 text-state-ok-ink ring-1 ring-inset ring-emerald-500/20",
    },
    REJECTED: {
      label: "Rejected",
      className: "bg-surface-hover text-ink-mid",
    },
    FAILED: {
      label: "Failed",
      className: "bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20",
    },
  };
  const entry = map[status];
  return (
    <span
      className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${entry.className}`}
    >
      {entry.label}
    </span>
  );
}

function buildPreview(
  toolName: string,
  rawArgs: string,
  targetLabel: string | null,
): string | null {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArgs) as Record<string, unknown>;
  } catch {
    return null;
  }
  const pick = (key: string): string | undefined => {
    const v = args[key];
    return typeof v === "string" ? v : undefined;
  };
  if (toolName === "send_email") {
    return `To: ${pick("to") || "?"} · ${pick("subject") || "No subject"}`;
  }
  if (toolName === "create_event") {
    const start = pick("startTime");
    const when = start
      ? new Date(start).toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
    const loc = pick("location");
    return `${pick("title") || "Event"}${when ? ` · ${when}` : ""}${loc ? ` · ${loc}` : ""}`;
  }
  if (toolName === "create_task" || toolName === "create_note") {
    return pick("title") || "Untitled";
  }
  if (toolName === "create_contact") {
    const email = pick("email");
    return `${pick("name") || "?"}${email ? ` (${email})` : ""}`;
  }
  if (toolName === "delete_task" || toolName === "delete_note" || toolName === "delete_contact") {
    const idKey =
      toolName === "delete_task"
        ? "task_id"
        : toolName === "delete_note"
          ? "note_id"
          : "contact_id";
    return `Delete: ${targetLabel || pick(idKey) || "?"}`;
  }
  if (toolName === "update_task" || toolName === "update_note" || toolName === "update_contact") {
    const idKey =
      toolName === "update_task"
        ? "task_id"
        : toolName === "update_note"
          ? "note_id"
          : "contact_id";
    return `Update: ${targetLabel || pick(idKey) || "?"}`;
  }
  return null;
}

function buildEmailPreview(
  rawArgs: string,
): { to: string; subject: string; body: string | null } | null {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArgs) as Record<string, unknown>;
  } catch {
    return null;
  }
  const pick = (key: string): string | null => {
    const value = args[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  return {
    to: pick("to") || pick("recipient") || "?",
    subject: pick("subject") || "No subject",
    body: pick("body") || pick("message"),
  };
}

// ─── Mobile native screen ──────────────────────────────────────────────────
//
// A purpose-built phone layout, not the desktop dashboard with chrome hidden.
// Rendered only below md; the desktop two-column layout above is untouched.
// iOS-style large title, segmented control, soft full-width cards.

function MobileDecisionQueue({
  actions,
  commitments,
  pendingCount,
  filter,
  setFilter,
  loading,
  onRefresh,
  actionLoading,
  onApprove,
  onReject,
  onSnooze,
}: {
  actions: PendingActionItem[];
  commitments: CommitmentItem[];
  pendingCount: number;
  filter: StatusFilter;
  setFilter: (f: StatusFilter) => void;
  loading: boolean;
  onRefresh: () => void;
  actionLoading: Record<string, "approve" | "reject" | "snooze" | null>;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onSnooze: (id: string) => void;
}) {
  const { t } = useT();
  const title =
    pendingCount > 0
      ? t("inbox.decisions")
      : commitments.length > 0
        ? t("inbox.tracking")
        : t("inbox.allClear");
  const subtitle =
    pendingCount > 0
      ? `${pendingCount} waiting for you`
      : commitments.length > 0
        ? `${commitments.length} commitment${commitments.length !== 1 ? "s" : ""} in the background`
        : t("inbox.nothingNeedsYou");

  return (
    <div>
      <header className="mb-5 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-role-page text-ink">{title}</h1>
          <p className="mt-1.5 text-role-body text-ink-mid">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-hover text-ink-mid transition active:bg-surface-inset disabled:opacity-50"
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={loading ? "animate-spin" : ""}
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <polyline points="21 3 21 9 15 9" />
          </svg>
        </button>
      </header>

      {actions.length > 0 && (
        <div
          role="group"
          aria-label="Filter decisions"
          className="mb-4 flex gap-1 rounded-control bg-surface-hover p-1"
        >
          <MobileSeg
            active={filter === "pending"}
            label={`Pending${pendingCount ? ` · ${pendingCount}` : ""}`}
            onClick={() => setFilter("pending")}
          />
          <MobileSeg active={filter === "all"} label="All" onClick={() => setFilter("all")} />
        </div>
      )}

      {loading && actions.length === 0 && (
        <div className="space-y-3">
          <div className="h-28 animate-pulse rounded-card bg-surface-hover" />
          <div className="h-28 animate-pulse rounded-card bg-surface-hover" />
        </div>
      )}

      {!loading && actions.length === 0 && <MobileEmpty commitmentCount={commitments.length} />}

      {actions.length > 0 && (
        <ul className="space-y-3">
          {actions.map((action) => (
            <li key={action.id}>
              <MobileActionCard
                action={action}
                loading={actionLoading[action.id] ?? null}
                onApprove={() => onApprove(action.id)}
                onReject={() => onReject(action.id)}
                onSnooze={() => onSnooze(action.id)}
              />
            </li>
          ))}
        </ul>
      )}

      <div className="mt-7">
        <ReplyNeededPanel />
      </div>
    </div>
  );
}

function MobileSeg({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex-1 rounded-chip py-2 text-role-label font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        active ? "bg-surface-panel text-ink shadow-sm" : "text-ink-mid active:text-ink"
      }`}
    >
      {label}
    </button>
  );
}

function MobileEmpty({ commitmentCount }: { commitmentCount: number }) {
  const { t } = useT();
  return (
    <div className="rounded-card bg-surface-raised px-6 py-12 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-surface-hover">
        <svg
          aria-hidden="true"
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="text-emerald-500"
        >
          <polyline points="20 6 9 17 4 12" />
        </svg>
      </div>
      <p className="text-role-head font-medium text-ink">{t("inbox.nothingToDecide")}</p>
      <p className="mx-auto mt-1.5 max-w-xs text-role-meta leading-relaxed text-ink-dim">
        {commitmentCount > 0
          ? `Klorn is watching your mail and calendar. ${commitmentCount} tracked in the background.`
          : t("inbox.emptyBodyMobile")}
      </p>
    </div>
  );
}

function MobileActionCard({
  action,
  loading,
  onApprove,
  onReject,
  onSnooze,
}: {
  action: PendingActionItem;
  loading: "approve" | "reject" | "snooze" | null;
  onApprove: () => void;
  onReject: () => void;
  onSnooze: () => void;
}) {
  // Same derivation as the desktop ActionCard, kept local so the desktop card
  // is never affected by mobile-only changes.
  const { t } = useT();
  const toolName = action.toolName || "prepared_action";
  const toolArgs = action.toolArgs || "{}";
  const emailPreview = toolName === "send_email" ? buildEmailPreview(toolArgs) : null;
  const toolPreview = buildPreview(toolName, toolArgs, action.targetLabel);
  const reasoning = splitReasoning(action.reasoning);
  const isPending = action.status === "PENDING";
  const risk = riskForTool(toolName);
  const heroSubject =
    emailPreview?.subject || action.conversationTitle || toolPreview || t(toolLabelKey(toolName));
  const context = reasoning.judgment || reasoning.situation || action.reasoning;

  return (
    <article className="overflow-hidden rounded-card bg-surface-raised">
      <div className="flex items-center justify-between gap-2 px-4 pt-3.5">
        <RiskBadge risk={risk} />
        <span className="text-role-caption text-ink-dim">{formatRelative(action.createdAt)}</span>
      </div>
      <div className="px-4 pt-2.5">
        <h3 className="break-words text-role-head leading-snug tracking-tight text-ink">
          {heroSubject}
        </h3>
        {context && (
          <p className="mt-1.5 line-clamp-3 text-role-meta leading-relaxed text-ink-mid">
            {context}
          </p>
        )}
        {/* Outbound body inline so a send_email can't be approved unseen. */}
        {emailPreview && (
          <div className="mt-3 rounded-control border border-line bg-surface-panel p-3">
            <p className="font-mono text-role-caption uppercase tracking-[0.14em] text-accent-deep">
              Email to send
            </p>
            <p className="mt-1 break-words text-role-caption text-ink-dim">To: {emailPreview.to}</p>
            <p className="mt-1 break-words text-role-caption text-ink-mid">
              Subject: {emailPreview.subject}
            </p>
            {emailPreview.body && (
              <p className="mt-1.5 whitespace-pre-wrap text-role-caption leading-relaxed text-ink-mid">
                {emailPreview.body}
              </p>
            )}
          </div>
        )}
      </div>
      {isPending ? (
        <div className="mt-3.5 space-y-2 px-4 pb-4">
          <button
            type="button"
            onClick={onApprove}
            disabled={!!loading}
            className="glow-primary ease-strong flex min-h-12 w-full items-center justify-center rounded-control bg-accent-solid text-role-label font-semibold text-accent-solid-ink transition duration-150 active:scale-[0.97] disabled:opacity-50"
          >
            {loading === "approve" ? (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            ) : (
              "Act now"
            )}
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onReject}
              disabled={!!loading}
              className="flex min-h-11 flex-1 items-center justify-center rounded-control border border-line text-role-label text-ink-mid transition active:bg-surface-hover disabled:opacity-50"
            >
              {loading === "reject" ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-400/30 border-t-slate-600" />
              ) : (
                "Skip"
              )}
            </button>
            <button
              type="button"
              onClick={onSnooze}
              disabled={!!loading}
              className="flex min-h-11 flex-1 items-center justify-center rounded-control border border-line text-role-label text-ink-mid transition active:bg-surface-hover disabled:opacity-50"
            >
              {loading === "snooze" ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-400/30 border-t-slate-500" />
              ) : (
                "Snooze 1h"
              )}
            </button>
          </div>
        </div>
      ) : (
        action.result && (
          <div className="mt-2 px-4 pb-4">
            <p className="truncate text-role-caption text-ink-dim">{action.result}</p>
          </div>
        )
      )}
    </article>
  );
}
