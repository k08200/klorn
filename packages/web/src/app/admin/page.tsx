"use client";

import { useEffect, useState } from "react";
import AuthGuard from "../../components/auth-guard";
import { useConfirm } from "../../components/confirm-dialog";
import RetentionDashboard from "../../components/retention-dashboard";
import { useToast } from "../../components/toast";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  plan: string;
  /** The account's own weekly AI limit in US cents; null = the plan's. */
  aiWeeklyLimitCents?: number | null;
  stripeId: string | null;
  createdAt: string;
  messageCount: number;
  _count: { conversations: number; tasks: number };
}

interface ProviderConfig {
  enabled: boolean;
  present: string[];
  missing: string[];
  privateKey?: { present: boolean; parses: boolean; detail: string };
}

interface ProviderConfigHealth {
  apple: ProviderConfig;
  naver: ProviderConfig;
}

interface Stats {
  totalUsers: number;
  totalConversations: number;
  monthlyMessages: number;
  planDistribution: Record<string, number>;
  googleQuota?: { consumed: number; cap: number; remaining: number };
}

interface OpsMetrics {
  window: string;
  tools: { executed: number; errors: number; skipped: number; successRate: number };
  approvals: {
    proposed: number;
    approved: number;
    rejected: number;
    pending: number;
    approvalRate: number;
  };
  notifications: { sent: number; read: number; readRate: number };
  trust: {
    briefingTop3: {
      total: number;
      useful: number;
      wrong: number;
      later: number;
      done: number;
      usefulRate: number | null;
    };
    replyNeeded: {
      total: number;
      useful: number;
      wrong: number;
      later: number;
      done: number;
      usefulRate: number | null;
    };
  };
  activeUsers: { dau: number; wau: number; mau: number };
  tokens: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  recentErrors: Array<{
    summary: string;
    createdAt: string;
    userId: string;
    tool: string | null;
  }>;
}

interface PerfSnapshot {
  routes: Array<{
    route: string;
    count: number;
    errorCount: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  }>;
  capturedAt: string;
}

interface EvalReport {
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    failures: Array<{ id: string; name: string; severity: string; message: string }>;
  };
  results: Array<{
    id: string;
    name: string;
    description: string;
    category: string;
    severity: string;
    passed: boolean;
    message: string | null;
  }>;
  runAt: string;
}

type SectionError = { endpoint: string; message: string };

function AdminDashboard() {
  const { user, token } = useAuth();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [providerConfig, setProviderConfig] = useState<ProviderConfigHealth | null>(null);
  const [ops, setOps] = useState<OpsMetrics | null>(null);
  const [perf, setPerf] = useState<PerfSnapshot | null>(null);
  const [evalData, setEvalData] = useState<EvalReport | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<SectionError[]>([]);
  const [tab, setTab] = useState<"ops" | "users">("ops");

  useEffect(() => {
    if (!token) return;
    // allSettled — partial failures (e.g. one endpoint 404 on an older deploy)
    // must not blow up the whole page. Each section degrades independently.
    Promise.allSettled([
      apiFetch<{ users: UserRow[] }>("/api/admin/users"),
      apiFetch<Stats>("/api/admin/stats"),
      apiFetch<ProviderConfigHealth>("/api/admin/provider-config"),
      apiFetch<OpsMetrics>("/api/admin/ops"),
      apiFetch<PerfSnapshot>("/api/admin/perf"),
    ])
      .then(([usersRes, statsRes, providerRes, opsRes, perfRes]) => {
        const failed: SectionError[] = [];

        if (usersRes.status === "fulfilled") setUsers(usersRes.value.users);
        else failed.push({ endpoint: "/api/admin/users", message: errMsg(usersRes.reason) });

        if (statsRes.status === "fulfilled") setStats(statsRes.value);
        else failed.push({ endpoint: "/api/admin/stats", message: errMsg(statsRes.reason) });
        if (providerRes.status === "fulfilled") setProviderConfig(providerRes.value);
        else
          failed.push({
            endpoint: "/api/admin/provider-config",
            message: errMsg(providerRes.reason),
          });

        if (opsRes.status === "fulfilled") setOps(opsRes.value);
        else failed.push({ endpoint: "/api/admin/ops", message: errMsg(opsRes.reason) });

        if (perfRes.status === "fulfilled") setPerf(perfRes.value);
        else failed.push({ endpoint: "/api/admin/perf", message: errMsg(perfRes.reason) });

        setErrors(failed);
        if (failed.length > 0 && failed.length < 4) {
          toast(
            `Could not load ${failed.length} admin section${failed.length === 1 ? "" : "s"}.`,
            "error",
          );
        } else if (failed.length === 4) {
          toast("Could not reach admin endpoints. Check the API deployment.", "error");
        }
      })
      .finally(() => setLoading(false));
  }, [token, toast]);

  const updateUser = async (id: string, data: UserChange) => {
    try {
      const updated = await apiFetch<UserRow>(`/api/admin/users/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      });
      setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, ...updated } : u)));
      toast("Updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    }
  };

  const runEval = async () => {
    setEvalLoading(true);
    try {
      const data = await apiFetch<EvalReport>("/api/admin/eval");
      setEvalData(data);
      const summary = data.summary;
      if (summary.failed === 0) {
        toast(`All ${summary.total} eval scenarios passed.`, "success");
      } else {
        toast(`${summary.failed} of ${summary.total} eval scenarios failed.`, "error");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not run eval.", "error");
    } finally {
      setEvalLoading(false);
    }
  };

  const deleteUser = async (id: string, email: string) => {
    if (user?.email === email) {
      toast("You cannot delete the account you are currently using.", "error");
      return;
    }
    const confirmed = await confirm({
      title: "Delete account data?",
      message: `This permanently deletes ${email}, conversations, tasks, mail cache, and usage data from Klorn.`,
      confirmLabel: "Delete user",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await apiFetch(`/api/admin/users/${id}`, { method: "DELETE" });
      setUsers((prev) => prev.filter((u) => u.id !== id));
      toast("User deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-accent-muted border-t-transparent" />
      </div>
    );
  }

  if (user?.role !== "ADMIN") {
    return (
      <div className="flex h-full items-center justify-center text-ink-dim">
        Admin access required.
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto px-4 pb-28 pt-6 sm:px-6 md:py-10">
      <div className="mx-auto max-w-6xl space-y-6">
        {errors.length > 0 && (
          <div className="space-y-1 rounded-control border border-state-warn-line bg-state-warn-bg p-3 text-role-caption">
            <p className="font-medium text-state-warn-ink">Some sections could not load</p>
            {errors.map((e) => (
              <p key={e.endpoint} className="font-mono text-amber-600/80">
                {e.endpoint} — {e.message}
              </p>
            ))}
          </div>
        )}
        <header className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div>
            <h1 className="text-role-page text-ink">Operations console</h1>
            <p className="mt-2 max-w-2xl text-role-body text-ink-mid">
              Monitor execution quality, approval flow, user state, and cost from one compact view.
            </p>
          </div>
          <div className="flex w-full shrink-0 gap-1 rounded-control bg-surface-hover p-1 md:w-auto">
            <button
              type="button"
              onClick={() => setTab("ops")}
              className={`ease-strong flex-1 rounded-chip px-3 py-1.5 text-role-caption font-medium transition duration-150 active:scale-[0.97] md:flex-none ${tab === "ops" ? "seg-active bg-surface-panel text-ink" : "text-ink-mid hover:text-ink"}`}
            >
              Ops
            </button>
            <button
              type="button"
              onClick={() => setTab("users")}
              className={`ease-strong flex-1 rounded-chip px-3 py-1.5 text-role-caption font-medium transition duration-150 active:scale-[0.97] md:flex-none ${tab === "users" ? "seg-active bg-surface-panel text-ink" : "text-ink-mid hover:text-ink"}`}
            >
              Users
            </button>
          </div>
        </header>

        {/* Phase 1 retention — the metric that gates public launch */}
        <RetentionDashboard />

        {/* Agent Eval Harness */}
        <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-role-head font-medium text-ink">Decision agent eval</h2>
              <p className="mt-0.5 text-role-caption text-ink-dim">
                Check tool risk, dedupe, and plan-gate regressions.
              </p>
            </div>
            <button
              type="button"
              onClick={runEval}
              disabled={evalLoading}
              className="glow-primary ease-strong inline-flex h-9 items-center rounded-control bg-accent-solid px-3.5 text-role-caption font-semibold text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {evalLoading ? "Running..." : "Run eval"}
            </button>
          </div>
          {evalData && (
            <div className="space-y-2">
              <div className="flex items-center gap-4 text-role-caption tabular-nums">
                <span className="text-ink-mid">
                  {evalData.summary.passed}/{evalData.summary.total} passed
                </span>
                <span
                  className={`font-medium ${evalData.summary.failed === 0 ? "text-state-ok-ink" : "text-state-danger-ink"}`}
                >
                  Pass rate {(evalData.summary.passRate * 100).toFixed(0)}%
                </span>
                <span className="text-ink-mid">
                  {new Date(evalData.runAt).toLocaleString("en-US")}
                </span>
              </div>
              <div className="space-y-1">
                {evalData.results.map((r) => (
                  <div
                    key={r.id}
                    className={`flex items-start gap-2 text-role-caption p-2 rounded-control ${
                      r.passed
                        ? "bg-surface-raised"
                        : "border border-state-danger-line bg-state-danger-bg"
                    }`}
                  >
                    <span
                      className={`shrink-0 w-4 h-4 rounded-full flex items-center justify-center ${
                        r.passed
                          ? "bg-emerald-500/15 text-state-ok-ink"
                          : "bg-red-500/15 text-state-danger-ink"
                      }`}
                    >
                      <span className="sr-only">{r.passed ? "Passed" : "Failed"}</span>
                      <span aria-hidden="true">{r.passed ? "✓" : "✕"}</span>
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-ink-dim">{r.id}</span>
                        <span className="text-ink-mid">{r.name}</span>
                        <span className="text-role-caption uppercase text-ink-mid">
                          [{r.severity}]
                        </span>
                      </div>
                      {!r.passed && r.message && (
                        <p className="text-state-danger-ink mt-0.5">{r.message}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Stats */}
        {stats && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard label="Total users" value={stats.totalUsers} />
            <StatCard label="Decision threads" value={stats.totalConversations} />
            <StatCard label="Monthly turns" value={stats.monthlyMessages} />
            <StatCard
              label="Plan mix"
              value={Object.entries(stats.planDistribution)
                .map(([k, v]) => `${k}: ${v}`)
                .join(", ")}
            />
          </div>
        )}

        {stats?.googleQuota && <GoogleQuotaCard quota={stats.googleQuota} />}

        {providerConfig && <ProviderConfigCard health={providerConfig} />}

        {tab === "ops" && ops && (
          <div className="space-y-6">
            <section>
              <h2 className="mb-3 text-role-head font-medium text-ink-mid">Tool execution (7d)</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard
                  label="Success rate"
                  value={`${(ops.tools.successRate * 100).toFixed(1)}%`}
                />
                <StatCard label="Executed" value={ops.tools.executed} />
                <StatCard label="Errors" value={ops.tools.errors} />
                <StatCard label="Deduped" value={ops.tools.skipped} />
              </div>
            </section>

            <section>
              <h2 className="mb-3 text-role-head font-medium text-ink-mid">Approval flow (7d)</h2>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <StatCard
                  label="Approval rate"
                  value={`${(ops.approvals.approvalRate * 100).toFixed(1)}%`}
                />
                <StatCard label="Proposed" value={ops.approvals.proposed} />
                <StatCard label="Approved" value={ops.approvals.approved} />
                <StatCard label="Rejected" value={ops.approvals.rejected} />
                <StatCard label="Pending" value={ops.approvals.pending} />
              </div>
            </section>

            <section>
              <h2 className="mb-3 text-role-head font-medium text-ink-mid">
                Daily trust loop (7d)
              </h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard
                  label="Top-3 useful rate"
                  value={formatNullableRate(ops.trust?.briefingTop3.usefulRate)}
                />
                <StatCard label="Top-3 votes" value={ops.trust?.briefingTop3.total ?? 0} />
                <StatCard
                  label="Reply-needed accuracy"
                  value={formatNullableRate(ops.trust?.replyNeeded.usefulRate)}
                />
                <StatCard label="Reply votes" value={ops.trust?.replyNeeded.total ?? 0} />
              </div>
            </section>

            <section>
              <h2 className="mb-3 text-role-head font-medium text-ink-mid">
                Active users and notifications
              </h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard label="DAU" value={ops.activeUsers.dau} />
                <StatCard label="WAU" value={ops.activeUsers.wau} />
                <StatCard label="MAU" value={ops.activeUsers.mau} />
                <StatCard
                  label="Notification read rate"
                  value={`${(ops.notifications.readRate * 100).toFixed(1)}%`}
                />
              </div>
            </section>

            <section>
              <h2 className="mb-3 text-role-head font-medium text-ink-mid">
                Model cost ledger (7d)
              </h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard label="Est. cost" value={`$${ops.tokens.estimatedCostUsd.toFixed(2)}`} />
                <StatCard label="Prompt tokens" value={ops.tokens.promptTokens.toLocaleString()} />
                <StatCard
                  label="Completion tokens"
                  value={ops.tokens.completionTokens.toLocaleString()}
                />
                <StatCard label="Total tokens" value={ops.tokens.totalTokens.toLocaleString()} />
              </div>
            </section>

            {perf && perf.routes.length > 0 && (
              <section>
                <h2 className="mb-3 text-role-head font-medium text-ink-mid">
                  Route latency (since last restart)
                </h2>
                {/* Mobile: stacked cards; the 7-column table is unreadable when it
                    only scrolls sideways on a phone. */}
                <div className="space-y-2 sm:hidden">
                  {perf.routes.slice(0, 20).map((r) => (
                    <div
                      key={r.route}
                      className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-3 text-role-caption"
                    >
                      <p className="font-mono text-ink-mid break-all">{r.route}</p>
                      <dl className="mt-2 grid grid-cols-3 gap-2">
                        <RouteStat label="Count" value={`${r.count}`} />
                        <RouteStat
                          label="Errors"
                          value={`${r.errorCount}`}
                          tone={r.errorCount > 0 ? "error" : "muted"}
                        />
                        <RouteStat label="p50" value={`${r.p50}ms`} />
                        <RouteStat
                          label="p95"
                          value={`${r.p95}ms`}
                          tone={r.p95 > 1000 ? "warn" : "muted"}
                        />
                        <RouteStat
                          label="p99"
                          value={`${r.p99}ms`}
                          tone={r.p99 > 1000 ? "warn" : "muted"}
                        />
                        <RouteStat
                          label="Max"
                          value={`${r.max}ms`}
                          tone={r.max > 2000 ? "error" : "muted"}
                        />
                      </dl>
                    </div>
                  ))}
                </div>
                <div className="panel-elevated hidden overflow-x-auto rounded-card border border-line/70 bg-surface-panel sm:block">
                  <table className="w-full text-role-caption">
                    <thead>
                      <tr className="border-b border-line-soft text-left text-ink-mid">
                        <th className="p-3">Route</th>
                        <th className="p-3">Count</th>
                        <th className="p-3">Errors</th>
                        <th className="p-3">p50</th>
                        <th className="p-3">p95</th>
                        <th className="p-3">p99</th>
                        <th className="p-3">Max</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-soft">
                      {perf.routes.slice(0, 20).map((r) => (
                        <tr key={r.route} className="row-wash">
                          <td className="p-3 font-mono text-ink-mid">{r.route}</td>
                          <td className="p-3 tabular-nums text-ink-mid">{r.count}</td>
                          <td
                            className={`p-3 tabular-nums ${r.errorCount > 0 ? "text-rose-600" : "text-ink-mid"}`}
                          >
                            {r.errorCount}
                          </td>
                          <td className="p-3 tabular-nums text-ink-mid">{r.p50}ms</td>
                          <td
                            className={`p-3 tabular-nums ${r.p95 > 1000 ? "text-state-warn-ink" : "text-ink-mid"}`}
                          >
                            {r.p95}ms
                          </td>
                          <td
                            className={`p-3 tabular-nums ${r.p99 > 1000 ? "text-state-warn-ink" : "text-ink-mid"}`}
                          >
                            {r.p99}ms
                          </td>
                          <td
                            className={`p-3 tabular-nums ${r.max > 2000 ? "text-rose-600" : "text-ink-mid"}`}
                          >
                            {r.max}ms
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {ops.recentErrors.length > 0 && (
              <section>
                <h2 className="mb-3 text-role-head font-medium text-ink-mid">Recent errors</h2>
                <div className="panel-elevated divide-y divide-line-soft rounded-card border border-line/70 bg-surface-panel">
                  {ops.recentErrors.map((e) => (
                    <div
                      key={`${e.createdAt}-${e.userId}-${e.summary}`}
                      className="row-wash p-3 text-role-caption"
                    >
                      <div className="flex justify-between mb-1">
                        <span className="text-rose-600 font-mono">
                          {e.tool || (e.summary.startsWith("Agent error") ? "Agent loop" : "Agent")}
                        </span>
                        <span className="text-ink-mid">
                          {new Date(e.createdAt).toLocaleString("en-US")}
                        </span>
                      </div>
                      <p className="truncate text-ink-mid">{e.summary}</p>
                      <p className="mt-1 text-ink-mid">User: {e.userId.slice(0, 8)}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {tab === "users" && (
          <>
            {/* Mobile: stacked cards. A 8-column table only scrolls sideways on a
                phone; below `sm` each user renders as a labeled card instead. */}
            <div className="space-y-3 sm:hidden">
              {users.map((u) => (
                <UserCard key={u.id} user={u} onUpdate={updateUser} onDelete={deleteUser} />
              ))}
            </div>

            {/* Desktop: full table, still wrapped for horizontal scroll safety. */}
            <div className="panel-elevated hidden overflow-x-auto rounded-card border border-line/70 bg-surface-panel sm:block">
              <table className="w-full text-role-body">
                <thead>
                  <tr className="border-b border-line-soft text-left text-ink-mid">
                    <th className="p-3 pr-4">Email</th>
                    <th className="p-3 pr-4">Name</th>
                    <th className="p-3 pr-4">Role</th>
                    <th className="p-3 pr-4">Plan</th>
                    <th className="p-3 pr-4">AI limit ($/week)</th>
                    <th className="p-3 pr-4">Turns</th>
                    <th className="p-3 pr-4">Threads</th>
                    <th className="p-3 pr-4">Joined</th>
                    <th className="p-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {users.map((u) => (
                    <tr key={u.id} className="row-wash">
                      <td className="p-3 pr-4 text-ink-mid">
                        <span className="flex items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className={`avatar-ring flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-role-caption font-semibold text-white ${avatarGradient(u.name || u.email)}`}
                          >
                            {senderInitials(u.name || u.email)}
                          </span>
                          {u.email}
                        </span>
                      </td>
                      <td className="p-3 pr-4 text-ink-mid">{u.name || "-"}</td>
                      <td className="p-3 pr-4">
                        <select
                          aria-label={`Role for ${u.email}`}
                          value={u.role}
                          onChange={(e) => updateUser(u.id, { role: e.target.value })}
                          className="min-h-11 rounded border border-line bg-surface-panel px-2 py-1 text-role-caption text-ink focus:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent/25"
                        >
                          <option value="USER">USER</option>
                          <option value="ADMIN">ADMIN</option>
                        </select>
                      </td>
                      <td className="p-3 pr-4">
                        <select
                          aria-label={`Plan for ${u.email}`}
                          value={u.plan}
                          onChange={(e) => updateUser(u.id, { plan: e.target.value })}
                          className="min-h-11 rounded border border-line bg-surface-panel px-2 py-1 text-role-caption text-ink focus:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent/25"
                        >
                          <option value="FREE">FREE</option>
                          <option value="PRO">PRO</option>
                          <option value="MAX">MAX</option>
                          <option value="ENTERPRISE">ENTERPRISE</option>
                        </select>
                      </td>
                      <td className="p-3 pr-4">
                        <AiLimitField user={u} onUpdate={updateUser} />
                      </td>
                      <td className="p-3 pr-4 tabular-nums text-ink-mid">{u.messageCount}</td>
                      <td className="p-3 pr-4 tabular-nums text-ink-mid">
                        {u._count.conversations}
                      </td>
                      <td className="p-3 pr-4 text-role-caption tabular-nums text-ink-mid">
                        {new Date(u.createdAt).toLocaleDateString("en-US")}
                      </td>
                      <td className="p-3">
                        {u.role !== "ADMIN" && (
                          <button
                            type="button"
                            onClick={() => deleteUser(u.id, u.email)}
                            className="ease-strong inline-flex min-h-11 items-center rounded-control border border-state-danger-line bg-state-danger-bg px-2.5 text-role-caption font-medium text-state-danger-ink transition duration-150 hover:bg-state-danger-bg active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Google's unverified-app allowance — the one number that can quietly end
 * sign-ups. The allowance is spent over the project's LIFETIME and does not
 * reset, so this gets a bar rather than another stat tile: the shape of what
 * is left is the point, not the digit.
 *
 * The count is a lower bound (accounts Klorn created); the Cloud console
 * stays the authority. Said on the card so nobody treats it as exact.
 */
function GoogleQuotaCard({
  quota,
}: {
  quota: { consumed: number; cap: number; remaining: number };
}) {
  const pct = Math.min(100, Math.round((quota.consumed / quota.cap) * 100));
  const critical = quota.remaining <= 10;
  const caution = !critical && quota.remaining <= 25;
  const fill = critical ? "bg-rose-500" : caution ? "bg-amber-500" : "bg-accent-solid";

  return (
    <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-role-caption text-ink-mid">Google unverified-app slots</p>
        <p className="text-role-caption tabular-nums text-ink-mid">
          <span
            className={`text-role-head font-semibold ${critical ? "text-rose-500" : "text-ink"}`}
          >
            {quota.remaining}
          </span>{" "}
          left of {quota.cap}
        </p>
      </div>
      <div
        role="progressbar"
        aria-valuenow={quota.consumed}
        aria-valuemin={0}
        aria-valuemax={quota.cap}
        aria-label="Google unverified-app slots consumed"
        className="mt-3 h-2 w-full overflow-hidden rounded-full bg-surface-inset"
      >
        <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-role-caption leading-5 text-ink-mid">
        {quota.consumed} accounts created. Spent over the project lifetime and never reset — CASA
        verification is what removes the ceiling. Approximate: the Cloud console is the authority.
      </p>
    </section>
  );
}

/**
 * Social-login configuration, as names and booleans. `?error=apple_config`
 * says a deployment is misconfigured but not which of five vars is at fault —
 * and a key pasted into a field that strips newlines looks, from outside,
 * exactly like a missing one.
 */
function ProviderConfigCard({ health }: { health: ProviderConfigHealth }) {
  const rows = [
    ["Apple", health.apple],
    ["Naver", health.naver],
  ] as const;

  return (
    <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
      <p className="text-role-caption text-ink-mid">Social login configuration</p>
      <div className="mt-3 space-y-3">
        {rows.map(([label, cfg]) => {
          const keyBroken = cfg.privateKey?.present && !cfg.privateKey.parses;
          const broken = cfg.enabled && (cfg.missing.length > 0 || keyBroken);
          return (
            <div key={label} className="rounded-control border border-line/70 p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-role-body font-medium text-ink">{label}</span>
                <span
                  className={`text-role-caption font-medium ${
                    broken ? "text-rose-500" : cfg.enabled ? "text-ink-mid" : "text-ink-dim"
                  }`}
                >
                  {broken ? "misconfigured" : cfg.enabled ? "enabled" : "off"}
                </span>
              </div>
              {cfg.missing.length > 0 && (
                <p className="mt-1.5 text-role-caption leading-5 text-ink-mid">
                  Not set: <span className="font-mono text-ink">{cfg.missing.join(", ")}</span>
                </p>
              )}
              {keyBroken && (
                <p className="mt-1.5 text-role-caption leading-5 text-rose-500">
                  Private key does not parse as ES256 — {cfg.privateKey?.detail}. A paste that lost
                  its newlines lands here.
                </p>
              )}
              {cfg.enabled && cfg.missing.length === 0 && !keyBroken && (
                <p className="mt-1.5 text-role-caption leading-5 text-ink-mid">
                  All variables set{cfg.privateKey ? ", signing key parses" : ""}.
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
      <p className="text-role-caption text-ink-mid">{label}</p>
      <p className="mt-1 text-role-head tabular-nums text-ink">{value}</p>
    </div>
  );
}

function RouteStat({
  label,
  value,
  tone = "muted",
}: {
  label: string;
  value: string;
  tone?: "muted" | "warn" | "error";
}) {
  const valueTone =
    tone === "error" ? "text-rose-600" : tone === "warn" ? "text-state-warn-ink" : "text-ink-mid";
  return (
    <div>
      <dt className="text-role-caption uppercase tracking-wide text-ink-dim">{label}</dt>
      <dd className={`mt-0.5 font-medium tabular-nums ${valueTone}`}>{value}</dd>
    </div>
  );
}

interface UserChange {
  plan?: string;
  role?: string;
  aiWeeklyLimitCents?: number | null;
}

/** The highest limit the API takes (api billing/account-ai-limit.ts), in dollars. */
const AI_LIMIT_MAX_USD = 1000;

/**
 * The account's own AI limit per week, in dollars; empty = the plan's. In force
 * while AI_WEEKLY_LIMIT_ENABLED is on for the user. Every change is recorded.
 */
function AiLimitField({
  user,
  onUpdate,
}: {
  user: UserRow;
  onUpdate: (id: string, data: UserChange) => void;
}) {
  const cents = user.aiWeeklyLimitCents ?? null;
  const stored = cents === null ? "" : String(cents / 100);
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored]);
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        onUpdate(user.id, {
          aiWeeklyLimitCents: value.trim() === "" ? null : Math.round(Number(value) * 100),
        });
      }}
    >
      <input
        aria-label={`AI limit per week in dollars for ${user.email}, empty for the plan's`}
        type="number"
        inputMode="decimal"
        min={0.01}
        max={AI_LIMIT_MAX_USD}
        step={0.01}
        placeholder="Plan"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="min-h-11 w-20 rounded border border-line bg-surface-panel px-2 py-1 text-role-caption text-ink focus:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent/25"
      />
      <button
        type="submit"
        disabled={value.trim() === stored}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-control border border-line px-2 text-role-caption font-medium text-ink disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
      >
        Set
      </button>
    </form>
  );
}

function UserCard({
  user,
  onUpdate,
  onDelete,
}: {
  user: UserRow;
  onUpdate: (id: string, data: UserChange) => void;
  onDelete: (id: string, email: string) => void;
}) {
  return (
    <div className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4 text-role-body">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`avatar-ring flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-role-label font-semibold text-white ${avatarGradient(user.name || user.email)}`}
          >
            {senderInitials(user.name || user.email)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-ink">{user.email}</p>
            <p className="text-role-caption text-ink-mid">{user.name || "-"}</p>
          </div>
        </div>
        {user.role !== "ADMIN" && (
          <button
            type="button"
            onClick={() => onDelete(user.id, user.email)}
            className="ease-strong inline-flex min-h-11 shrink-0 items-center rounded-control border border-state-danger-line bg-state-danger-bg px-2.5 text-role-caption font-medium text-state-danger-ink transition duration-150 hover:bg-state-danger-bg active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
          >
            Delete
          </button>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="text-role-caption text-ink-mid">
          Role
          <select
            aria-label={`Role for ${user.email}`}
            value={user.role}
            onChange={(e) => onUpdate(user.id, { role: e.target.value })}
            className="mt-1 block min-h-11 w-full rounded border border-line bg-surface-panel px-2 py-1 text-role-caption text-ink focus:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent/25"
          >
            <option value="USER">USER</option>
            <option value="ADMIN">ADMIN</option>
          </select>
        </label>
        <label className="text-role-caption text-ink-mid">
          Plan
          <select
            aria-label={`Plan for ${user.email}`}
            value={user.plan}
            onChange={(e) => onUpdate(user.id, { plan: e.target.value })}
            className="mt-1 block min-h-11 w-full rounded border border-line bg-surface-panel px-2 py-1 text-role-caption text-ink focus:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent/25"
          >
            <option value="FREE">FREE</option>
            <option value="PRO">PRO</option>
            <option value="MAX">MAX</option>
            <option value="ENTERPRISE">ENTERPRISE</option>
          </select>
        </label>
      </div>
      <div className="mt-3 text-role-caption text-ink-mid">
        <p className="mb-1">AI limit ($/week)</p>
        <AiLimitField user={user} onUpdate={onUpdate} />
      </div>
      <div className="mt-3 flex gap-4 text-role-caption tabular-nums text-ink-mid">
        <span>Turns: {user.messageCount}</span>
        <span>Threads: {user._count.conversations}</span>
        <span>Joined {new Date(user.createdAt).toLocaleDateString("en-US")}</span>
      </div>
    </div>
  );
}

// Monogram avatar helpers — local replica of the email/page.tsx pattern
// (deliberately not imported; each surface keeps its own copy).
function senderInitials(name: string): string {
  const words = name
    .replace(/["'()[\]]/g, "")
    .split(/[\s·|,@]+/)
    .filter(Boolean);
  if (words.length === 0) return "@";
  return words
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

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

function errMsg(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  return String(reason);
}

function formatNullableRate(value: number | null | undefined): string {
  if (typeof value !== "number") return "n/a";
  return `${(value * 100).toFixed(1)}%`;
}

export default function AdminPage() {
  return (
    <AuthGuard>
      <AdminDashboard />
    </AuthGuard>
  );
}
