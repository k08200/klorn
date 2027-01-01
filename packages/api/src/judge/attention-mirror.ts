/**
 * Producer that mirrors PendingAction lifecycle into AttentionItem.
 *
 * Call shape:
 *   - After `pendingAction.create` →  upsertAttentionForPendingAction(...)
 *   - After a single PA status update →  upsertAttentionForPendingAction(...)
 *   - After a bulk PA status update (e.g. expire) →
 *       bulkResolveAttentionForPendingActions(ids, finalStatus)
 *
 * Upserts are idempotent and keyed on (source=PENDING_ACTION, sourceId=pa.id),
 * so re-running is always safe — useful when chat.ts updates a PA twice within
 * the approve flow (claim → result/error).
 *
 * Failures are caught and logged but do not throw, since the AttentionItem is
 * a derived projection and the source PendingAction is the source of truth.
 * Future PRs can flip this to strict consistency if needed.
 */

import type { AttentionSource, AttentionStatus, AttentionType } from "@prisma/client";
import { getToolRisk } from "../agentcore/agent-logic.js";
import { AUTOPILOT_LEVEL, type AutopilotLevel } from "../agentcore/agent-mode.js";
import { keyboardTriageEnabled } from "../config.js";
import { prisma } from "../db.js";
import { getSuppressionSet, isSuppressed } from "../learning/feedback-adaptor.js";
import type { EngagementKind } from "../learning/sender-policy.js";
import { isConfirmedCommitment } from "../pim/commitment-confirmation.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { CLEAR_AGENT_TIER, NOT_AGENT_SET } from "./agent-tier.js";
import { attentionHashInputOf, computeAttentionInputHash } from "./attention-input-hash.js";
import { CLEAR_OVERRIDE_UNDO } from "./attention-override.js";
import { recordDecision, recordEmailDecision } from "./decision-label.js";
import { gmailImportantSnapshot } from "./gmail-important-snapshot.js";
import type { PocJudgement } from "./poc-judge.js";
import type { Tier } from "./tiers.js";
import { type V3ItemFields, v3Columns } from "./v3/live-item.js";

// Typed wrapper around attentionItem.upsert. The where uses the userId-scoped
// compound unique (userId, source, sourceId) so an upsert can never collide
// with another user's row even when a sourceId is shared (GITHUB/calendar).
function upsertAttentionItem(args: {
  where: {
    userId_source_sourceId: { userId: string; source: AttentionSource; sourceId: string };
  };
  create: object;
  update: object;
}): Promise<unknown> {
  return (prisma.attentionItem.upsert as unknown as (a: unknown) => Promise<unknown>)(args);
}

export interface PendingActionLike {
  id: string;
  userId: string;
  toolName: string;
  status: string;
  reasoning: string | null;
}

const TITLE_MAX_LEN = 120;

function statusFor(paStatus: string): AttentionStatus {
  switch (paStatus) {
    case "PENDING":
      return "OPEN";
    case "REJECTED":
      return "DISMISSED";
    // EXECUTED + FAILED both close the loop — the user has already seen the
    // outcome message in the chat, so the queue entry is resolved either way.
    case "EXECUTED":
    case "FAILED":
      return "RESOLVED";
    default:
      return "OPEN";
  }
}

function titleFor(pa: PendingActionLike): string {
  const reason = pa.reasoning?.trim();
  if (reason)
    return reason.length > TITLE_MAX_LEN ? `${reason.slice(0, TITLE_MAX_LEN - 1)}…` : reason;
  return pa.toolName.replace(/_/g, " ");
}

// PendingAction priority is fixed at 100 — strictly above any task or event
// score so the canonical rule "user-blocking decisions never get buried" holds
// even when an URGENT overdue task is sitting in the queue.
const PENDING_ACTION_PRIORITY = 100;

function autonomyLevelForPendingAction(pa: PendingActionLike): AutopilotLevel {
  const risk = getToolRisk(pa.toolName);
  if (risk === "LOW") return AUTOPILOT_LEVEL.SAFE_AUTO;
  if (risk === "MEDIUM") return AUTOPILOT_LEVEL.APPROVAL;
  return AUTOPILOT_LEVEL.SUGGEST;
}

function evidence(
  source: string,
  sourceId: string,
  facts: Array<{ label: string; value: string }>,
) {
  return { source, sourceId, facts };
}

function pendingActionCost(pa: PendingActionLike): string {
  if (pa.toolName === "send_email") {
    return "A late reply could create relationship or scheduling risk.";
  }
  if (pa.toolName === "create_event") {
    return "If the time is not confirmed, prep and follow-up work may slip.";
  }
  if (pa.toolName.startsWith("delete_")) {
    return "Confirm the delete decision first because it may be hard to undo.";
  }
  return "If the decision stays pending, the related workstream may stall.";
}

// ─── Lane Escalation ───────────────────────────────────────────────────────
// Maps item characteristics to a canonical lane. Which lanes are reachable
// depends on TIER_V2_ENABLED (default-ON since 2026-08-18) — see judge/tiers.ts.
// SILENT: not worth surfacing (noise reduction)
// QUEUE:  added to inbox for async review
// PUSH:   warrants an active push notification — this is the top of the
//         escalation ladder. The highest-urgency cases (meeting starting,
//         deadline expiring, counterparty blocked) are still PUSH; their
//         urgency lives in the tierReason copy, not in a separate tier. See
//         tiers.ts for why the old CALL tier was retired.
// AUTO:   low-risk, pre-approved action eligible for auto-execution

export type { Tier };

function tierForPendingAction(autonomyLevel: AutopilotLevel): { tier: Tier; tierReason: string } {
  if (autonomyLevel === AUTOPILOT_LEVEL.SAFE_AUTO) {
    return { tier: "AUTO", tierReason: "action.lowRiskAuto" };
  }
  return { tier: "QUEUE", tierReason: "action.awaitingApproval" };
}

function tierForTask(priority: string, isOverdue: boolean): { tier: Tier; tierReason: string } {
  if (isOverdue && priority === "URGENT") {
    return {
      tier: "PUSH",
      tierReason: "task.overdueUrgent",
    };
  }
  if (isOverdue && priority === "HIGH") {
    return { tier: "PUSH", tierReason: "task.overdueHigh" };
  }
  if (priority === "URGENT") {
    return { tier: "PUSH", tierReason: "task.urgentDueToday" };
  }
  return { tier: "QUEUE", tierReason: "task.dueToday" };
}

function tierForCalendarEvent(priority: number): { tier: Tier; tierReason: string } {
  // priority 90+ means starting within ~15 minutes — top-urgency PUSH.
  // 70–89 keeps the existing "within the hour" PUSH.
  if (priority >= 90) {
    return { tier: "PUSH", tierReason: "meeting.startingNow" };
  }
  if (priority >= 70) {
    return { tier: "PUSH", tierReason: "meeting.startingWithinHour" };
  }
  return { tier: "QUEUE", tierReason: "meeting.today" };
}

/** Below this a commitment never leaves the SILENT lane (the prior rule). */
const COMMITMENT_MIN_SURFACE_CONFIDENCE = 0.5;

/**
 * Whether the commitment may interrupt (PUSH = Mac banner + Today's "Needs you
 * now"). Only a confirmed commitment does: a rule-mined suggestion is something
 * to confirm in the ledger, never a ping. A "likely done" stamp does not change
 * this — it is a hint the user settles with Done, not a verdict.
 */
type CommitmentInterrupt = "allowed" | "suggestion";

function interruptFor(c: CommitmentLike): CommitmentInterrupt {
  return isConfirmedCommitment(c) ? "allowed" : "suggestion";
}

/** A suggestion ranks with the undated rows: below real work in every queue read. */
const SUGGESTION_MAX_PRIORITY = 40;

function tierForCommitment(
  type: "COMMITMENT_DUE" | "COMMITMENT_OVERDUE" | "COMMITMENT_UNCONFIRMED",
  priority: number,
  confidence: number,
  interrupt: CommitmentInterrupt,
): { tier: Tier; tierReason: string } {
  if (interrupt === "suggestion") {
    if (type === "COMMITMENT_UNCONFIRMED" || confidence < COMMITMENT_MIN_SURFACE_CONFIDENCE) {
      return { tier: "SILENT", tierReason: "commitment.needsDate" };
    }
    return { tier: "QUEUE", tierReason: "commitment.suggested" };
  }
  if (type === "COMMITMENT_OVERDUE" && priority >= 80) {
    return {
      tier: "PUSH",
      tierReason: "commitment.overdueHighPriority",
    };
  }
  if (type === "COMMITMENT_OVERDUE") {
    return { tier: "PUSH", tierReason: "commitment.overdue" };
  }
  if (type === "COMMITMENT_UNCONFIRMED" || confidence < COMMITMENT_MIN_SURFACE_CONFIDENCE) {
    return { tier: "SILENT", tierReason: "commitment.needsDate" };
  }
  if (priority >= 70) {
    return { tier: "PUSH", tierReason: "commitment.dueSoon" };
  }
  return { tier: "QUEUE", tierReason: "commitment.tracked" };
}

/**
 * Upsert the AttentionItem mirroring this PendingAction. Safe to call after
 * either a create or an update — uses the (source, sourceId) unique key.
 */
export async function upsertAttentionForPendingAction(pa: PendingActionLike): Promise<void> {
  const status = statusFor(pa.status);
  const isResolved = status !== "OPEN";
  const type: AttentionType = "DECISION";
  const autonomyLevel = autonomyLevelForPendingAction(pa);
  let { tier, tierReason } = tierForPendingAction(autonomyLevel);
  const suppressed = await getSuppressionSet(pa.userId);
  if (isSuppressed(suppressed, "PENDING_ACTION", type, PENDING_ACTION_PRIORITY)) {
    tier = "SILENT";
    tierReason = "Silenced — you consistently dismiss this signal type";
  }

  try {
    await upsertAttentionItem({
      where: {
        userId_source_sourceId: { userId: pa.userId, source: "PENDING_ACTION", sourceId: pa.id },
      },
      create: {
        userId: pa.userId,
        source: "PENDING_ACTION",
        sourceId: pa.id,
        type,
        status,
        priority: PENDING_ACTION_PRIORITY,
        autonomyLevel,
        title: titleFor(pa),
        body: pa.reasoning,
        suggestedAction: pa.toolName.replace(/_/g, " "),
        costOfIgnoring: pendingActionCost(pa),
        evidence: evidence("PENDING_ACTION", pa.id, [
          { label: "Prepared action", value: pa.toolName.replace(/_/g, " ") },
          { label: "Risk level", value: getToolRisk(pa.toolName) ?? "READ_ONLY" },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
      update: {
        status,
        priority: PENDING_ACTION_PRIORITY,
        autonomyLevel,
        title: titleFor(pa),
        body: pa.reasoning,
        suggestedAction: pa.toolName.replace(/_/g, " "),
        costOfIgnoring: pendingActionCost(pa),
        evidence: evidence("PENDING_ACTION", pa.id, [
          { label: "Prepared action", value: pa.toolName.replace(/_/g, " ") },
          { label: "Risk level", value: getToolRisk(pa.toolName) ?? "READ_ONLY" },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] upsert failed for PendingAction", err, {
      ids: { pendingActionId: pa.id },
    });
  }
}

/**
 * Mark every AttentionItem mirroring one of these PendingActions as resolved.
 * Used by bulk lifecycle operations (expire job, cascade cleanup) where we
 * already know the final status applies uniformly to the whole batch.
 */
export async function bulkResolveAttentionForPendingActions(
  pendingActionIds: string[],
  finalStatus: "REJECTED" | "EXECUTED" | "FAILED",
): Promise<void> {
  if (pendingActionIds.length === 0) return;
  const status = statusFor(finalStatus);
  try {
    // Intentionally NOT userId-scoped: the system-wide expiry sweep passes an
    // authoritative cross-user set of PendingAction UUIDs (the other caller, a
    // replaced chat draft, passes ids it read by userId). sourceId is a per-row
    // uuid (no cross-user collision), so matching on it alone is correct here —
    // adding a single userId would be wrong (the ids span users) and per-user
    // batching would be needless complexity.
    await prisma.attentionItem.updateMany({
      where: {
        source: "PENDING_ACTION",
        sourceId: { in: pendingActionIds },
      },
      data: {
        status,
        resolvedAt: new Date(),
      },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] bulkResolveAttentionForPendingActions failed", err, {
      ids: { count: pendingActionIds.length },
    });
  }
}

// ─── Tasks ──────────────────────────────────────────────────────────────────
// Tasks have a time-based surfacing rule: they only enter the queue once the
// dueDate is today or already past. The producer is therefore not "every task
// change" — it's "tasks whose due window is open." Callers fall into two
// shapes: (a) write-time hooks for status/dueDate changes, (b) read-time
// backfill from `buildInboxSummary`.

export interface TaskLike {
  id: string;
  userId: string;
  title: string;
  status: string;
  priority: string;
  dueDate: Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfTodayMs(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function priorityForTask(task: TaskLike, isOverdue: boolean): number {
  let p = 50;
  if (isOverdue) p += 20;
  if (task.priority === "URGENT") p += 20;
  else if (task.priority === "HIGH") p += 10;
  return p;
}

function taskCost(task: TaskLike, isOverdue: boolean): string {
  if (isOverdue) return "The due date has passed, so related follow-ups may slip.";
  if (task.priority === "URGENT" || task.priority === "HIGH") {
    return "If it is not handled today, high-priority work rolls into tomorrow.";
  }
  return "It is due today, so missing it can back up the work queue.";
}

/**
 * Surface a task into the queue if its due window is open. No-op for tasks
 * that are not yet due today, so this is safe to call on every task change.
 *
 * If the task is already DONE we clear the AttentionItem instead — the user
 * already finished it, so the queue entry should resolve.
 */
export async function upsertAttentionForTask(task: TaskLike, now = Date.now()): Promise<void> {
  // No due date → no time-based surfacing rule applies.
  if (!task.dueDate) return;

  const dueMs = task.dueDate.getTime();
  if (!Number.isFinite(dueMs)) return;

  const todayStart = startOfTodayMs(now);
  const tomorrowStart = todayStart + DAY_MS;

  // Only surface if due today or earlier. Future-dated tasks stay invisible
  // until their day comes.
  if (dueMs >= tomorrowStart) return;

  const isOverdue = dueMs < todayStart;
  const status: AttentionStatus = task.status === "DONE" ? "RESOLVED" : "OPEN";
  const isResolved = status !== "OPEN";
  const type: AttentionType = "DEADLINE";
  let { tier, tierReason } = tierForTask(task.priority, isOverdue);
  const suppressed = await getSuppressionSet(task.userId);
  if (isSuppressed(suppressed, "TASK", type, priorityForTask(task, isOverdue))) {
    tier = "SILENT";
    tierReason = "Silenced — you consistently dismiss this signal type";
  }

  try {
    await upsertAttentionItem({
      where: { userId_source_sourceId: { userId: task.userId, source: "TASK", sourceId: task.id } },
      create: {
        userId: task.userId,
        source: "TASK",
        sourceId: task.id,
        type,
        status,
        priority: priorityForTask(task, isOverdue),
        autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
        title: task.title,
        suggestedAction: task.status === "DONE" ? null : "review task",
        costOfIgnoring: taskCost(task, isOverdue),
        evidence: evidence("TASK", task.id, [
          { label: "Priority", value: task.priority },
          { label: "Due date", value: task.dueDate.toISOString() },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
      update: {
        status,
        priority: priorityForTask(task, isOverdue),
        autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
        title: task.title,
        suggestedAction: task.status === "DONE" ? null : "review task",
        costOfIgnoring: taskCost(task, isOverdue),
        evidence: evidence("TASK", task.id, [
          { label: "Priority", value: task.priority },
          { label: "Due date", value: task.dueDate.toISOString() },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] upsert failed for Task", err, { ids: { taskId: task.id } });
  }
}

/** The queue mirror of one of `userId`'s tasks that was deleted. */
export async function deleteAttentionForTask(taskId: string, userId: string): Promise<void> {
  try {
    await prisma.attentionItem.deleteMany({ where: { userId, source: "TASK", sourceId: taskId } });
  } catch (err) {
    logDbFailure("[attention-mirror] deleteAttentionForTask failed", err, { ids: { taskId } });
  }
}

/**
 * Bulk-delete every AttentionItem belonging to a user. Used by user data
 * deletion flows that wipe per-source tables but not the User row itself
 * (so the FK cascade does not fire).
 */
export async function deleteAllAttentionForUser(userId: string): Promise<void> {
  try {
    await prisma.attentionItem.deleteMany({ where: { userId } });
  } catch (err) {
    logDbFailure("[attention-mirror] deleteAllAttentionForUser failed", err, { ids: { userId } });
  }
}

// ─── Calendar Events ───────────────────────────────────────────────────────
// Calendar events surface as MEETING_PREP for the day they happen. Future
// dates stay invisible until their morning; past events resolve so they don't
// linger. Like tasks, the "is it surfaceable right now?" check happens inside
// the upsert, so write-time hooks can call this on every change without
// guarding the timing themselves.

export interface CalendarEventLike {
  id: string;
  userId: string;
  title: string;
  startTime: Date;
  endTime?: Date | null;
}

const SOON_WINDOW_MS = 60 * 60 * 1000; // "starting within an hour" → priority bump

export async function upsertAttentionForCalendarEvent(
  event: CalendarEventLike,
  now = Date.now(),
): Promise<void> {
  const start = event.startTime.getTime();
  if (!Number.isFinite(start)) return;

  const todayStart = startOfTodayMs(now);
  const tomorrowStart = todayStart + DAY_MS;

  // Only events happening today are eligible.
  if (start < todayStart || start >= tomorrowStart) return;

  // Resolve only after the meeting actually ends — not the moment it starts.
  const endMs = event.endTime ? event.endTime.getTime() : start + 60 * 60 * 1000;
  const status: AttentionStatus = endMs < now ? "RESOLVED" : "OPEN";
  const isResolved = status !== "OPEN";
  const type: AttentionType = "MEETING_PREP";

  // Priority bump when the event is starting within the hour — that's the
  // window where the user actually needs prep.
  const priority = !isResolved && start - now <= SOON_WINDOW_MS ? 70 : 50;
  let { tier, tierReason } = tierForCalendarEvent(priority);
  const suppressed = await getSuppressionSet(event.userId);
  if (isSuppressed(suppressed, "CALENDAR_EVENT", "MEETING_PREP", priority)) {
    tier = "SILENT";
    tierReason = "Silenced — you consistently dismiss meeting prep signals";
  }

  try {
    await upsertAttentionItem({
      where: {
        userId_source_sourceId: {
          userId: event.userId,
          source: "CALENDAR_EVENT",
          sourceId: event.id,
        },
      },
      create: {
        userId: event.userId,
        source: "CALENDAR_EVENT",
        sourceId: event.id,
        type,
        status,
        priority,
        autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
        title: event.title,
        suggestedAction: "prepare meeting",
        costOfIgnoring:
          "If meeting context is missed, replies, materials, and commitments may be delayed.",
        evidence: evidence("CALENDAR_EVENT", event.id, [
          { label: "Start time", value: event.startTime.toISOString() },
          { label: "Queue type", value: type },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
      update: {
        status,
        priority,
        autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
        title: event.title,
        suggestedAction: "prepare meeting",
        costOfIgnoring:
          "If meeting context is missed, replies, materials, and commitments may be delayed.",
        evidence: evidence("CALENDAR_EVENT", event.id, [
          { label: "Start time", value: event.startTime.toISOString() },
          { label: "Queue type", value: type },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] upsert failed for CalendarEvent", err, {
      ids: { calendarEventId: event.id },
    });
  }
}

export async function deleteAttentionForCalendarEvents(
  eventIds: string[],
  userId: string,
): Promise<void> {
  if (eventIds.length === 0) return;
  try {
    // userId in the filter makes this delete self-scoping (defense-in-depth):
    // it mirrors the userId-scoped upserts and can't touch another user's rows
    // even if a future caller skips the route-layer ownership check.
    await prisma.attentionItem.deleteMany({
      where: { userId, source: "CALENDAR_EVENT", sourceId: { in: eventIds } },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] deleteAttentionForCalendarEvents failed", err, {
      ids: { userId, count: eventIds.length },
    });
  }
}

// ─── Notifications (agent_proposal only) ───────────────────────────────────
// agent_proposal notifications without an attached PendingAction surface as
// FOLLOWUP. These are typically legacy rows from before the PA → notification
// link was added; new proposals go through the PendingAction mirror so they
// don't get double-counted here.

export interface NotificationLike {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  pendingActionId: string | null;
}

export async function upsertAttentionForNotification(notif: NotificationLike): Promise<void> {
  // Only mirror agent_proposal notifications that aren't already represented
  // by a PendingAction — anything else is either noise or already in the
  // queue via another source.
  if (notif.type !== "agent_proposal") return;
  if (notif.pendingActionId !== null) return;

  const status: AttentionStatus = notif.isRead ? "DISMISSED" : "OPEN";
  const isResolved = status !== "OPEN";
  let tier: Tier = "QUEUE";
  let tierReason = "Agent proposal awaiting your review";
  const suppressed = await getSuppressionSet(notif.userId);
  if (isSuppressed(suppressed, "NOTIFICATION", "FOLLOWUP")) {
    tier = "SILENT";
    tierReason = "Silenced — you consistently dismiss agent proposals";
  }

  try {
    await upsertAttentionItem({
      where: {
        userId_source_sourceId: {
          userId: notif.userId,
          source: "NOTIFICATION",
          sourceId: notif.id,
        },
      },
      create: {
        userId: notif.userId,
        source: "NOTIFICATION",
        sourceId: notif.id,
        type: "FOLLOWUP",
        status,
        autonomyLevel: AUTOPILOT_LEVEL.SUGGEST,
        title: notif.title,
        body: notif.message,
        suggestedAction: "review proposal",
        costOfIgnoring: "If it is not reviewed, the prepared follow-up stays waiting.",
        evidence: evidence("NOTIFICATION", notif.id, [
          { label: "Notification type", value: notif.type },
          { label: "Unread", value: String(!notif.isRead) },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
      update: {
        status,
        autonomyLevel: AUTOPILOT_LEVEL.SUGGEST,
        title: notif.title,
        body: notif.message,
        suggestedAction: "review proposal",
        costOfIgnoring: "If it is not reviewed, the prepared follow-up stays waiting.",
        evidence: evidence("NOTIFICATION", notif.id, [
          { label: "Notification type", value: notif.type },
          { label: "Unread", value: String(!notif.isRead) },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] upsert failed for Notification", err, {
      ids: { notificationId: notif.id },
    });
  }
}

// ─── Commitments ────────────────────────────────────────────────────────────
// Commitments project into the queue with three different shapes:
//   - COMMITMENT_DUE:        OPEN, dueAt is today or in the near future
//   - COMMITMENT_OVERDUE:    OPEN, dueAt has passed
//   - COMMITMENT_UNCONFIRMED: OPEN, no parsed dueAt yet (LLM low-confidence
//                            or extractor couldn't pin a date)
// DONE/DISMISSED commitments resolve. SNOOZED commitments stay out of the
// queue until snoozedUntil passes (a future producer concern).

export interface CommitmentLike {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  status: string;
  dueAt: Date | null;
  dueText?: string | null;
  owner?: string | null;
  confidence: number;
  confirmedAt?: Date | null;
  completionSuggestedAt?: Date | null;
  kind?: string | null;
  madeBy?: string | null;
}

/**
 * The user's to-do behind an unattended reply that told someone the user
 * would get back to them (agentcore/auto-reply-follow-up.ts). No date was
 * promised, but the other side is waiting, so it belongs in the queue, never
 * hidden as a commitment that "needs a date".
 */
function isKlornFollowUp(c: CommitmentLike): boolean {
  return c.kind === "FOLLOW_UP" && c.madeBy === "KLORN" && c.owner === "USER" && !c.dueAt;
}

const COMMITMENT_NEAR_WINDOW_MS = 24 * 60 * 60 * 1000; // due "soon" = within 24h
const KLORN_FOLLOW_UP_COST =
  "Klorn's automatic reply told them you would get back to them; they are waiting for your reply.";

function commitmentTypeFor(
  c: CommitmentLike,
  now: number,
): "COMMITMENT_DUE" | "COMMITMENT_OVERDUE" | "COMMITMENT_UNCONFIRMED" {
  if (!c.dueAt) return "COMMITMENT_UNCONFIRMED";
  const due = c.dueAt.getTime();
  if (!Number.isFinite(due)) return "COMMITMENT_UNCONFIRMED";
  return due < now ? "COMMITMENT_OVERDUE" : "COMMITMENT_DUE";
}

function priorityForCommitment(
  type: "COMMITMENT_DUE" | "COMMITMENT_OVERDUE" | "COMMITMENT_UNCONFIRMED",
  c: CommitmentLike,
  now: number,
): number {
  if (type === "COMMITMENT_OVERDUE") return 80;
  if (type === "COMMITMENT_UNCONFIRMED") return 40; // below baseline — needs human triage
  // COMMITMENT_DUE — bump if due within 24h
  if (c.dueAt && c.dueAt.getTime() - now <= COMMITMENT_NEAR_WINDOW_MS) return 70;
  return 55;
}

function commitmentCost(
  type: "COMMITMENT_DUE" | "COMMITMENT_OVERDUE" | "COMMITMENT_UNCONFIRMED",
  c: CommitmentLike,
): string {
  if (type === "COMMITMENT_OVERDUE")
    return "The commitment is overdue and may affect trust or downstream timing.";
  if (type === "COMMITMENT_UNCONFIRMED") {
    return "The due date is unclear, so it is easy to miss unless it is confirmed now.";
  }
  return c.owner === "COUNTERPARTY"
    ? "If the counterparty does not deliver on time, the next decision may stall."
    : "If this slips, the other side may be blocked on their next step.";
}

export async function upsertAttentionForCommitment(
  c: CommitmentLike,
  now = Date.now(),
): Promise<void> {
  const status: AttentionStatus =
    c.status === "DONE" || c.status === "DISMISSED" ? "RESOLVED" : "OPEN";
  const isResolved = status !== "OPEN";
  const type = commitmentTypeFor(c, now);
  const interrupt = interruptFor(c);
  const duePriority = priorityForCommitment(type, c, now);
  const priority =
    interrupt === "suggestion" ? Math.min(duePriority, SUGGESTION_MAX_PRIORITY) : duePriority;
  let { tier, tierReason } = tierForCommitment(type, duePriority, c.confidence, interrupt);
  const klornFollowUp = isKlornFollowUp(c);
  if (klornFollowUp) {
    tier = "QUEUE";
    tierReason = "commitment.klornToldThemYouWillReply";
  }
  const suppressed = await getSuppressionSet(c.userId);
  if (isSuppressed(suppressed, "COMMITMENT", type, priority)) {
    tier = "SILENT";
    tierReason = "Silenced — you consistently dismiss this commitment type";
  }

  try {
    await upsertAttentionItem({
      where: { userId_source_sourceId: { userId: c.userId, source: "COMMITMENT", sourceId: c.id } },
      create: {
        userId: c.userId,
        source: "COMMITMENT",
        sourceId: c.id,
        type,
        status,
        priority,
        autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
        confidence: c.confidence,
        title: c.title,
        body: c.description,
        suggestedAction: klornFollowUp
          ? "reply"
          : type === "COMMITMENT_UNCONFIRMED"
            ? "confirm commitment"
            : "review commitment",
        costOfIgnoring: klornFollowUp ? KLORN_FOLLOW_UP_COST : commitmentCost(type, c),
        evidence: evidence("COMMITMENT", c.id, [
          { label: "Owner", value: c.owner ?? "UNKNOWN" },
          { label: "Due", value: c.dueAt?.toISOString() ?? c.dueText ?? "unconfirmed" },
          { label: "Confidence", value: String(c.confidence) },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
      update: {
        status,
        type,
        priority,
        autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
        confidence: c.confidence,
        title: c.title,
        body: c.description,
        suggestedAction: klornFollowUp
          ? "reply"
          : type === "COMMITMENT_UNCONFIRMED"
            ? "confirm commitment"
            : "review commitment",
        costOfIgnoring: klornFollowUp ? KLORN_FOLLOW_UP_COST : commitmentCost(type, c),
        evidence: evidence("COMMITMENT", c.id, [
          { label: "Owner", value: c.owner ?? "UNKNOWN" },
          { label: "Due", value: c.dueAt?.toISOString() ?? c.dueText ?? "unconfirmed" },
          { label: "Confidence", value: String(c.confidence) },
        ]),
        resolvedAt: isResolved ? new Date() : null,
        tier,
        tierReason,
        // Not judge/LLM-authored text, but overrideAttentionTier() isn't
        // source-restricted and can set this true on any AttentionItem. Reset
        // on every producer write so a stale override can't outlive the
        // tierReason content it was stamped against (calibration-snapshot's
        // manualOverrides KPI is source-unfiltered).
        isManualOverride: false,
      },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] upsert failed for Commitment", err, {
      ids: { commitmentId: c.id },
    });
  }
}

export async function deleteAttentionForCommitments(
  commitmentIds: string[],
  userId: string,
): Promise<void> {
  if (commitmentIds.length === 0) return;
  try {
    // Self-scoping by userId (defense-in-depth) — see deleteAttentionForCalendarEvents.
    await prisma.attentionItem.deleteMany({
      where: { userId, source: "COMMITMENT", sourceId: { in: commitmentIds } },
    });
  } catch (err) {
    logDbFailure("[attention-mirror] deleteAttentionForCommitments failed", err, {
      ids: { userId, count: commitmentIds.length },
    });
  }
}

// ─── POC firewall: EmailMessage → AttentionItem ────────────────────────────
//
// Every email the poc-judge classifies gets mirrored to an AttentionItem
// keyed on (source=EMAIL, sourceId=EmailMessage.id). The existing firewall
// route already groups items by lane, so emails appear in the same lane
// buckets as PendingActions, with the email's own subject
// and sender shown via the EMAIL source-specific join below.
//
// Idempotent for a NEW item — re-running for the same email overwrites the tier
// and tier reason. A RE-JUDGE of an existing item (options.rejudge) never
// overwrites a human override or an agent lane: see EmailUpsertOptions.

export interface EmailJudgementLike {
  tier: "SILENT" | "INFO" | "QUEUE" | "MEETING" | "PUSH" | "AUTO";
  /** v2: may Klorn answer this unattended (tier-policy floors)? */
  autoEligible?: boolean;
  reason: string;
  features?: {
    confidence: number;
    senderTrust: number;
    reversibility: number;
    urgency: number;
  };
  source?: PocJudgement["source"];
}

export interface EmailLike {
  id: string;
  userId: string;
  from: string;
  subject: string;
  snippet: string | null;
  // Labels participate in the classification decision (CATEGORY_PROMOTIONS
  // is one of the fast-path SILENT triggers, see poc-judge.ts), so they
  // must be part of the content-addressed hash. Callers that don't know
  // the label set yet should pass [] explicitly rather than relying on
  // an undefined default — null vs [] would invalidate every legacy row.
  labels: string[];
  receivedAt: Date;
  /** Provider message id: tells Gmail mail apart for the IP24 snapshot. */
  gmailId?: string;
}

function emailTitleFor(email: EmailLike): string {
  const subject = email.subject?.trim() || "(no subject)";
  return subject.length > TITLE_MAX_LEN ? `${subject.slice(0, TITLE_MAX_LEN - 1)}…` : subject;
}

// Map 4 features to a 0-100 priority so the firewall queue can sort
// stably even when many emails share the same tier. Higher urgency and
// higher confidence float to the top.
function emailPriority(j: EmailJudgementLike): number {
  const f = j.features;
  if (!f) return 50;
  const urgencyScore = f.urgency * 60;
  const confidenceScore = f.confidence * 30;
  const trustScore = f.senderTrust * 10;
  return Math.round(Math.min(100, Math.max(1, urgencyScore + confidenceScore + trustScore)));
}

/** How an email upsert ended. `preserved` means nothing was written. */
export type EmailUpsertOutcome = "written" | "preserved";

export interface EmailUpsertOptions {
  /**
   * The item already exists and this is a RE-JUDGE of it (the stale-hash heal,
   * the operator re-judge). The write is then a guarded `updateMany`, mirroring
   * fallback-rejudge: it only matches while no human override and no MCP agent
   * lane is on the row, so a decision made WHILE the judge ran — the LLM call
   * takes seconds — is never overwritten. It creates nothing. Zero rows means
   * `preserved`, and the caller must skip every side effect that follows
   * (GHSA-cxc5-fmqv-pxv6: a human always wins). A NEW item (ingest, backfill)
   * leaves this off and keeps the plain upsert.
   */
  rejudge?: boolean;
  /**
   * Attention engine v3 live decision columns (judge/v3/live-item.ts), set for
   * users under JUDGE_V3_POLICY. Absent: those columns are not touched.
   */
  v3?: V3ItemFields;
}

/** What a judgement refreshes on an existing email item and sets on a new one. */
function emailRefreshFields(
  email: EmailLike,
  judgement: EmailJudgementLike,
  inputHash: string,
  inputHashAt: Date,
) {
  return {
    priority: emailPriority(judgement),
    // Confidence on the classification itself (not the underlying ground
    // truth). Used by callers that surface "the model is unsure" UI.
    confidence: judgement.features?.confidence ?? 0.5,
    title: emailTitleFor(email),
    body: email.snippet ?? null,
    evidence: evidence("EMAIL", email.id, [
      { label: "From", value: email.from },
      { label: "Received", value: email.receivedAt.toISOString() },
      { label: "Judged by", value: judgement.source ?? "unknown" },
    ]),
    tier: judgement.tier,
    tierReason: judgement.reason,
    autoEligible: judgement.autoEligible ?? false,
    inputHash,
    inputHashAt,
  };
}

type EmailRefreshFields = ReturnType<typeof emailRefreshFields>;

function emailCreateFields(email: EmailLike, fields: EmailRefreshFields) {
  return {
    userId: email.userId,
    source: "EMAIL",
    sourceId: email.id,
    type: "REPLY_NEEDED",
    status: "OPEN",
    autonomyLevel: AUTOPILOT_LEVEL.OBSERVE,
    suggestedAction: null,
    costOfIgnoring: null,
    surfacedAt: email.receivedAt,
    ...fields,
    // judgement.reason is LLM-authored — never let it set the ground-truth
    // flag, even if it happens to say "Manual override" (GHSA-cxc5-fmqv-pxv6).
    isManualOverride: false,
  };
}

async function writeEmailItem(
  email: EmailLike,
  fields: EmailRefreshFields & Partial<ReturnType<typeof v3Columns>>,
  rejudge: boolean,
): Promise<EmailUpsertOutcome> {
  if (rejudge) {
    const { count } = await prisma.attentionItem.updateMany({
      where: {
        userId: email.userId,
        source: "EMAIL",
        sourceId: email.id,
        isManualOverride: false,
        ...NOT_AGENT_SET,
      },
      data: fields,
    });
    return count > 0 ? "written" : "preserved";
  }
  await upsertAttentionItem({
    where: {
      userId_source_sourceId: { userId: email.userId, source: "EMAIL", sourceId: email.id },
    },
    create: emailCreateFields(email, fields),
    // Intentionally NOT setting status here. A re-judge (Naver poll, backfill
    // sweep) must refresh the classification but preserve the user's terminal
    // decision — forcing OPEN resurrected items the user had already
    // DISMISSED/RESOLVED. New emails still get OPEN via create.
    update: {
      ...fields,
      // Reset on every re-judge: a prior genuine override must not survive
      // as "true" over fresh judge-authored tierReason text.
      isManualOverride: false,
      // Same for an MCP agent's stamp (step A2b): the tier is judge-authored again.
      ...CLEAR_AGENT_TIER,
      // And for a manual override's undo snapshot (KEYBOARD_TRIAGE): the row is
      // no longer what that override wrote, so there is nothing left to undo.
      ...(keyboardTriageEnabled() ? CLEAR_OVERRIDE_UNDO : {}),
    },
  });
  return "written";
}

export async function upsertAttentionForEmailJudgement(
  email: EmailLike,
  judgement: EmailJudgementLike,
  /** Learned-engagement grounding that fed this judgement, for the ledger. */
  engagementKind: EngagementKind | null = null,
  options: EmailUpsertOptions = {},
): Promise<EmailUpsertOutcome> {
  // Content-addressed classification — see attention-input-hash.ts.
  // Same bytes that fed the classifier are the bytes we hash so any
  // post-decision mutation invalidates the cached tier at read time.
  const fields = {
    ...emailRefreshFields(
      email,
      judgement,
      computeAttentionInputHash(attentionHashInputOf(email)),
      new Date(),
    ),
    ...(options.v3 ? v3Columns(options.v3) : {}),
  };

  let outcome: EmailUpsertOutcome;
  try {
    outcome = await writeEmailItem(email, fields, options.rejudge === true);
  } catch (err) {
    // NOT best-effort: this write is what makes the judge's decision visible
    // in the firewall UI. Swallowing it lets "judge decided PUSH" and "user
    // can see it" silently diverge (the push may fire with no item behind it),
    // and defeats the callers' "never silently dropped from triage" catch,
    // which can only observe a throw. Capture and rethrow.
    logDbFailure("[attention-mirror] upsert failed for Email", err, { ids: { emailId: email.id } });
    captureDbFailure("[attention-mirror] upsert failed for Email", err, {
      tags: { scope: "attention-mirror.email-upsert" },
      extra: { emailId: email.id, tier: judgement.tier },
    });
    throw err;
  }

  if (outcome === "preserved") {
    // A human or an agent decided this item while the judge ran (or it is gone).
    // Their decision stands, and nothing below may run: the ledger row would be
    // refreshed to a tier that is not the one shown.
    console.debug("[attention-mirror] re-judge skipped: item was decided meanwhile");
    return outcome;
  }

  // Append the immutable decision label (best-effort, never throws). Records
  // the tier we SHOWED + the features behind it so per-user PUSH recall and
  // over-suppression can be measured later — AttentionItem.tier gets clobbered
  // by a manual override, this row does not. See decision-label.ts.
  if (judgement.features) {
    await recordEmailDecision({
      userId: email.userId,
      sourceId: email.id,
      shownTier: judgement.tier,
      features: judgement.features,
      sender: email.from,
      decidedBy: judgement.source ?? null,
      engagementKind,
      // Only a fresh first judgement snapshots Gmail's marker: a re-judge or a
      // late backfill reads labels Gmail may have changed since (it adds
      // IMPORTANT after a reply). Stored on create only (decision-label.ts).
      gmailImportant: gmailImportantSnapshot(email, { rejudge: options.rejudge === true }),
    });
  }
  return outcome;
}
