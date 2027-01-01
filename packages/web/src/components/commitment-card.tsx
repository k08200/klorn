"use client";

import { useState } from "react";
import { apiFetch } from "../lib/api";
import { isTasteUsed } from "../lib/taste-notice";
import { useToast } from "./toast";

export interface CommitmentItem {
  id: string;
  title: string;
  description: string | null;
  status: "OPEN" | "DONE" | "DISMISSED" | "SNOOZED";
  kind: "DELIVERABLE" | "FOLLOW_UP" | "DECISION" | "MEETING" | "REVIEW";
  owner: "USER" | "COUNTERPARTY" | "TEAM" | "UNKNOWN";
  dueAt: string | null;
  dueText: string | null;
  sourceType: string;
  /** The source row's id — for EMAIL, the EmailMessage id (/email/:id). */
  sourceId?: string | null;
  /** Mail text the extraction came from. Untrusted: render as text only. */
  evidenceText?: string | null;
  confidence: number;
  /** Server-decided: confidence >= 0.7 or the user confirmed it. */
  confirmed?: boolean;
  confirmedAt?: string | null;
  /** A later reply in the thread suggested it was kept (likely done / delivered). */
  completionSuggestedAt?: string | null;
  createdAt: string;
  trustBadge?: "reliable" | "mostly_reliable" | "unreliable" | "unknown" | null;
  trustLabel?: string | null;
}

interface PathStep {
  step: string;
  action: "task" | "event" | "email" | "check";
  dueIso: string;
  estimatedMinutes: number;
  taskId?: string | null;
  eventId?: string | null;
}

interface CommitmentPathData {
  id: string;
  commitmentId: string;
  steps: PathStep[];
  builtAt: string;
  model: string | null;
}

export type CommitmentLoadingState = "done" | "dismiss" | "snooze" | null;

interface CommitmentCardProps {
  commitment: CommitmentItem;
  loading: CommitmentLoadingState;
  onDone: () => void;
  onDismiss: () => void;
  onSnooze: () => void;
}

export function CommitmentCard({
  commitment,
  loading,
  onDone,
  onDismiss,
  onSnooze,
}: CommitmentCardProps) {
  const { toast } = useToast();
  const [pathExpanded, setPathExpanded] = useState(false);
  const [pathData, setPathData] = useState<CommitmentPathData | null>(null);
  const [pathLoading, setPathLoading] = useState(false);
  const [materializingStep, setMaterializingStep] = useState<number | "all" | null>(null);
  const [materializedSteps, setMaterializedSteps] = useState<Set<number>>(new Set());

  const loadPath = async () => {
    if (pathData || pathLoading) return;
    setPathLoading(true);
    try {
      const result = await apiFetch<{ success: boolean; path: CommitmentPathData }>(
        `/api/commitments/${commitment.id}/path`,
      );
      setPathData(result.path);
      const existing = new Set<number>();
      result.path.steps.forEach((step, i) => {
        if (step.taskId) existing.add(i);
      });
      setMaterializedSteps(existing);
    } catch {
      toast("Could not load fulfillment plan.", "error");
    } finally {
      setPathLoading(false);
    }
  };

  const togglePath = () => {
    if (!pathExpanded) loadPath();
    setPathExpanded((prev) => !prev);
  };

  const materializeStep = async (index: number) => {
    if (materializingStep !== null) return;
    setMaterializingStep(index);
    try {
      await apiFetch<{ success: boolean; taskId: string }>(
        `/api/commitments/${commitment.id}/path/steps/${index}/materialize`,
        { method: "POST" },
      );
      setMaterializedSteps((prev) => new Set([...prev, index]));
      toast("Task created.", "success");
    } catch (err) {
      if (!isTasteUsed(err)) toast("Could not create task.", "error");
    } finally {
      setMaterializingStep(null);
    }
  };

  const materializeAll = async () => {
    if (materializingStep !== null || !pathData) return;
    setMaterializingStep("all");
    try {
      const result = await apiFetch<{ success: boolean; taskIds: string[] }>(
        `/api/commitments/${commitment.id}/path/materialize-all`,
        { method: "POST" },
      );
      const next = new Set(materializedSteps);
      for (let i = 0; i < pathData.steps.length; i++) next.add(i);
      setMaterializedSteps(next);
      toast(
        `${result.taskIds.length} task${result.taskIds.length === 1 ? "" : "s"} created.`,
        "success",
      );
    } catch (err) {
      if (!isTasteUsed(err)) toast("Could not create tasks.", "error");
    } finally {
      setMaterializingStep(null);
    }
  };

  const rebuildPath = async () => {
    if (pathLoading) return;
    setPathLoading(true);
    try {
      const result = await apiFetch<{ success: boolean; path: CommitmentPathData }>(
        `/api/commitments/${commitment.id}/path/rebuild`,
        { method: "POST" },
      );
      setPathData(result.path);
      setMaterializedSteps(new Set());
      toast("Plan rebuilt.", "success");
    } catch {
      toast("Could not rebuild plan.", "error");
    } finally {
      setPathLoading(false);
    }
  };

  return (
    <article className="rounded-card border border-line/70 bg-surface-panel p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <CommitmentOwnerBadge owner={commitment.owner} />
            {commitment.owner === "COUNTERPARTY" &&
              commitment.trustBadge &&
              commitment.trustBadge !== "unknown" && (
                <TrustBadge badge={commitment.trustBadge} label={commitment.trustLabel ?? null} />
              )}
            <span className="text-role-caption text-ink-dim">
              {commitmentKindLabel(commitment.kind)}
            </span>
            <span className="text-role-caption text-ink-mid">{commitmentDueLabel(commitment)}</span>
          </div>
          <p className="mt-2 text-role-body font-medium text-ink break-words">{commitment.title}</p>
          {commitment.description && (
            <p className="mt-1 text-role-caption text-ink-mid line-clamp-2">
              {commitment.description}
            </p>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onDone}
          disabled={!!loading}
          className="glow-primary ease-strong inline-flex min-w-[72px] items-center justify-center gap-1.5 rounded-control bg-accent-solid px-3 py-1.5 text-role-caption font-medium text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading === "done" ? (
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" />
          ) : (
            "Done"
          )}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={!!loading}
          className="ease-strong inline-flex min-w-[72px] items-center justify-center gap-1.5 rounded-control border border-line bg-surface-panel/70 px-3 py-1.5 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading === "dismiss" ? (
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-line-strong/40 border-t-slate-600" />
          ) : (
            "Dismiss"
          )}
        </button>
        <button
          type="button"
          onClick={togglePath}
          className="ease-strong inline-flex items-center justify-center gap-1 rounded-control border border-line bg-surface-panel/70 px-3 py-1.5 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97]"
        >
          {pathExpanded ? "Hide plan" : "View plan"}
        </button>
        <button
          type="button"
          onClick={onSnooze}
          disabled={!!loading}
          title="Hide for 24h — will resurface automatically"
          className="ease-strong inline-flex items-center justify-center gap-1 rounded-control px-2 py-1.5 text-role-caption text-ink-dim transition duration-150 hover:bg-state-info-bg hover:text-accent-deeper active:scale-[0.97] disabled:opacity-50"
        >
          {loading === "snooze" ? (
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-400/30 border-t-slate-500" />
          ) : (
            "Snooze 24h"
          )}
        </button>
      </div>

      {pathExpanded && (
        <CommitmentPathPanel
          pathData={pathData}
          loading={pathLoading}
          materializingStep={materializingStep}
          materializedSteps={materializedSteps}
          onMaterializeStep={materializeStep}
          onMaterializeAll={materializeAll}
          onRebuild={rebuildPath}
        />
      )}
    </article>
  );
}

function CommitmentOwnerBadge({ owner }: { owner: CommitmentItem["owner"] }) {
  const entry = commitmentOwnerEntry(owner);
  return (
    <span
      className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${entry.className}`}
    >
      {entry.label}
    </span>
  );
}

function TrustBadge({
  badge,
  label,
}: {
  badge: NonNullable<CommitmentItem["trustBadge"]>;
  label: string | null;
}) {
  const map: Record<string, { shortLabel: string; className: string }> = {
    reliable: {
      shortLabel: "Reliable",
      className: "bg-emerald-500/10 text-state-ok-ink ring-1 ring-inset ring-emerald-500/20",
    },
    mostly_reliable: {
      shortLabel: "Usually reliable",
      className: "bg-amber-500/10 text-state-warn-ink ring-1 ring-inset ring-amber-500/20",
    },
    unreliable: {
      shortLabel: "Often late",
      className: "bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20",
    },
  };
  const entry = map[badge];
  if (!entry) return null;
  return (
    <span
      className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${entry.className}`}
      title={label ?? undefined}
    >
      {entry.shortLabel}
    </span>
  );
}

function commitmentOwnerEntry(owner: CommitmentItem["owner"]): {
  label: string;
  className: string;
} {
  switch (owner) {
    case "USER":
      return {
        label: "Mine",
        className: "bg-emerald-500/10 text-state-ok-ink ring-1 ring-inset ring-emerald-500/20",
      };
    case "COUNTERPARTY":
      return {
        label: "Counterparty",
        className: "bg-accent/10 text-accent-deep ring-1 ring-inset ring-accent/20",
      };
    case "TEAM":
      return {
        label: "Team",
        className: "bg-accent/10 text-accent-deep ring-1 ring-inset ring-accent/20",
      };
    case "UNKNOWN":
      return {
        label: "Needs owner",
        className: "bg-surface-hover text-ink-mid",
      };
  }
}

function commitmentKindLabel(kind: CommitmentItem["kind"]): string {
  const labels: Record<CommitmentItem["kind"], string> = {
    DELIVERABLE: "Deliverable",
    FOLLOW_UP: "Follow-up",
    DECISION: "Decision",
    MEETING: "Meeting",
    REVIEW: "Review",
  };
  return labels[kind];
}

function commitmentDueLabel(commitment: CommitmentItem): string {
  if (commitment.dueText) return commitment.dueText;
  if (commitment.dueAt) {
    return new Date(commitment.dueAt).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  }
  return "No due date";
}

function CommitmentPathPanel({
  pathData,
  loading,
  materializingStep,
  materializedSteps,
  onMaterializeStep,
  onMaterializeAll,
  onRebuild,
}: {
  pathData: CommitmentPathData | null;
  loading: boolean;
  materializingStep: number | "all" | null;
  materializedSteps: Set<number>;
  onMaterializeStep: (index: number) => void;
  onMaterializeAll: () => void;
  onRebuild: () => void;
}) {
  if (loading && !pathData) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        <p className="text-role-caption text-ink-dim animate-pulse">Building fulfillment plan...</p>
      </div>
    );
  }

  if (!pathData) return null;

  const allMaterialized =
    pathData.steps.length > 0 && pathData.steps.every((_, i) => materializedSteps.has(i));

  const actionIcon = (action: PathStep["action"]) => {
    const icons: Record<PathStep["action"], string> = {
      task: "□",
      event: "◷",
      email: "✉",
      check: "✓",
    };
    return icons[action] ?? "□";
  };

  return (
    <div className="mt-4 border-t border-line pt-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-role-caption font-semibold text-accent-deep">Fulfillment plan</p>
        <div className="flex items-center gap-3">
          {!allMaterialized && (
            <button
              type="button"
              onClick={onMaterializeAll}
              disabled={materializingStep !== null}
              className="text-role-caption font-medium text-accent-deep transition duration-150 hover:text-accent-deeper disabled:opacity-50"
            >
              {materializingStep === "all" ? "Creating..." : "Create all tasks"}
            </button>
          )}
          <button
            type="button"
            onClick={onRebuild}
            disabled={loading}
            className="text-role-caption text-ink-dim transition duration-150 hover:text-ink-muted disabled:opacity-50"
          >
            {loading ? "Rebuilding..." : "Rebuild"}
          </button>
        </div>
      </div>

      <ol className="space-y-2">
        {pathData.steps.map((step, i) => {
          const isMaterialized = materializedSteps.has(i);
          const dueLabel = new Date(step.dueIso).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
          });
          return (
            <li
              key={`${step.dueIso}-${i}`}
              className={`flex items-start gap-3 rounded-control border p-3 text-role-caption ${
                isMaterialized ? "border-accent/20 bg-accent/5" : "border-line bg-surface-raised"
              }`}
            >
              <span className="mt-0.5 w-4 shrink-0 text-center font-mono text-role-caption text-ink-dim">
                {actionIcon(step.action)}
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={`leading-5 ${
                    isMaterialized ? "line-through text-ink-dim" : "text-ink"
                  }`}
                >
                  {step.step}
                </p>
                <p className="mt-0.5 text-role-caption text-ink-mid">
                  {dueLabel} · ~{step.estimatedMinutes}m
                </p>
              </div>
              {isMaterialized ? (
                <span className="shrink-0 text-role-caption font-medium text-accent-deep">
                  task ✓
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onMaterializeStep(i)}
                  disabled={materializingStep !== null}
                  className="ease-strong shrink-0 rounded-chip border border-line bg-surface-panel/70 px-2 py-0.5 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50"
                >
                  {materializingStep === i ? "..." : "+ task"}
                </button>
              )}
            </li>
          );
        })}
      </ol>

      <p className="mt-2 text-role-caption text-ink-mid">
        {pathData.model ?? "AI"} · {new Date(pathData.builtAt).toLocaleDateString("en-US")}
      </p>
    </div>
  );
}
