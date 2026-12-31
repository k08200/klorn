/**
 * Shared Tool Executor — Used by both chat routes and autonomous agent
 *
 * Extracts executeToolCall from chat.ts so background agents can use the same tools.
 */

import { planHasFeature, TOOL_FEATURE_MAP } from "../billing/stripe.js";
import { teamAvailabilityOpenTo } from "../config.js";
import { prisma } from "../db.js";
import {
  type ActionReceipt,
  ActionReceiptMismatchError,
  ActionReceiptSchemaError,
  isFloorAction,
  sendEmailPayloadHash,
  verifyReceipt,
} from "../judge/attention-floor.js";
import { upsertAttentionForCalendarEvent } from "../judge/attention-mirror.js";
import { forget, MEMORY_TOOLS, recall, remember } from "../learning/memory.js";
import { captureLlmFailure } from "../llm/report-llm-failure.js";
import { findUserEmail } from "../mail/email-lookup.js";
import { classifyEmails, GMAIL_TOOLS, listEmails, readEmail, readThread } from "../mail/gmail.js";
import { mailActionsFor } from "../mail/providers/dispatch.js";
import { markEmailReplied } from "../mail/reply-state.js";
import { resolveReplyThreading } from "../mail/reply-threading.js";
import { getSenderDossier } from "../mail/sender-dossier.js";
import { recordSentMessage, type SentOrigin } from "../mail/sent-messages.js";
import { getUserNotificationLanguage } from "../notify/notification-strings.js";
import { BRIEFING_TOOLS } from "../pim/briefing.js";
import {
  CALENDAR_TOOLS,
  checkConflicts,
  createEvent,
  deleteEvent,
  listEvents,
} from "../pim/calendar.js";
import { withoutLinkedTitles } from "../pim/calendar-read-format.js";
import { eventSourceForGoogleId } from "../pim/calendar-rows.js";
import {
  getUpcomingMeetings,
  joinMeeting,
  MEETING_TOOLS,
  summarizeMeeting,
} from "../pim/meeting.js";
import { getTeamAvailability } from "../pim/team-availability.js";
import { teamAvailabilityMembers } from "../pim/team-availability-members.js";
import { captureDbFailure } from "../report-db-failure.js";
import { captureError } from "../sentry.js";
import { stableStringify } from "../stable-json.js";
import { stripUntrusted, wrapUntrusted } from "../untrusted.js";
import { calculate, generatePassword, UTILITY_TOOLS } from "../utilities.js";
import { APPROVAL_REQUIRED_TOOLS } from "./agent-logic.js";
import { linkedAccountProblem, storedInbox } from "./chat-send-account.js";
import { FloorReceiptRequiredError } from "./floor-receipt-error.js";
import { executeSkill, listUserSkills, SKILL_TOOLS } from "./skill-executor.js";
import { ToolValidationError, toolFailureResult } from "./tool-failure.js";
import { capToolResult } from "./tool-result-budget.js";

const TIME_TOOL = {
  type: "function" as const,
  function: {
    name: "get_current_time",
    description:
      "Get the current date and time in the user's own time zone (IANA zone, local ISO 8601 with its offset, weekday) and in UTC.",
    parameters: { type: "object", properties: {}, required: [] },
  },
};

/// "What were we discussing with this person" — the sender dossier as a chat
/// tool. Reads only the user's own stored mail; cache-by-count inside the
/// module keeps repeat questions free.
const DOSSIER_TOOL = {
  type: "function" as const,
  function: {
    name: "sender_context",
    description:
      "Relationship context for one email sender, distilled from mail already exchanged: " +
      "who they are to the user, topics currently in flight, and the last outstanding " +
      "promise. Use when the user asks about a person or sender (e.g. 'what were we " +
      "discussing with alice@…', '이 사람과 무슨 얘기했지').",
    parameters: {
      type: "object",
      properties: {
        sender_email: {
          type: "string",
          description: "The sender's bare email address (user@domain).",
        },
      },
      required: ["sender_email"],
    },
  },
};

/// "When is the whole team free" — common free slots for a saved team or an
/// ad-hoc member list, intersected with the user's own calendar. Members
/// whose calendars are not visible are reported as UNKNOWN, never as free.
const TEAM_AVAILABILITY_TOOL = {
  type: "function" as const,
  function: {
    name: "team_availability",
    description:
      "Find time slots where the USER and a group of people are all free. Pass the name " +
      "of one of the user's saved teams (team_name), an explicit members list of email " +
      "addresses, or org_members: true for everyone in the user's Klorn organization. " +
      "Organization members are read only when they share free/busy (busy times only). " +
      "Members whose calendars are not visible come back in " +
      "unknownMembers — their availability is UNKNOWN, do not claim they are free. Use for " +
      "questions like 'AX팀 내일 언제 다 돼?' or 'find an hour for me, alice@ and bob@ this week'.",
    parameters: {
      type: "object",
      properties: {
        team_name: { type: "string", description: "Name of one of the user's saved teams." },
        org_members: {
          type: "boolean",
          description: "true = everyone else in the user's Klorn organization.",
        },
        members: {
          type: "array",
          items: { type: "string" },
          description: "Explicit member email addresses (used when team_name is not given).",
        },
        window_start: { type: "string", description: "ISO start of the search window." },
        window_end: { type: "string", description: "ISO end of the search window (max 14 days)." },
        duration_minutes: { type: "number", description: "Meeting length, default 60." },
      },
      required: ["window_start", "window_end"],
    },
  },
};

/// team_availability budget: 10 calls per user per 5 minutes, in-process
/// (single instance). One call can already answer a whole scheduling question.
const TEAM_AVAILABILITY_BUDGET = 10;
const TEAM_AVAILABILITY_WINDOW_MS = 5 * 60 * 1000;
const teamAvailabilityCalls = new Map<string, number[]>();
function consumeTeamAvailabilityBudget(userId: string): boolean {
  const now = Date.now();
  const calls = (teamAvailabilityCalls.get(userId) ?? []).filter(
    (t) => now - t < TEAM_AVAILABILITY_WINDOW_MS,
  );
  if (calls.length >= TEAM_AVAILABILITY_BUDGET) {
    teamAvailabilityCalls.set(userId, calls);
    return false;
  }
  calls.push(now);
  teamAvailabilityCalls.set(userId, calls);
  return true;
}

const GOOGLE_TOOLS = [...GMAIL_TOOLS, ...CALENDAR_TOOLS];

// Trust boundary: the assistant works on the user's OWN mail/calendar/tasks
// and never reaches the open web or third-party services. Tools that shipped
// user-derived content to external endpoints (web_search → DuckDuckGo,
// translate_text → mymemory, shorten_url → is.gd, convert_currency → CDN
// rates) are removed from the LLM surface entirely — they contradicted both
// the product promise ("email/calendar only") and the Limited Use commitment
// that Google user data is not transferred to third parties. Only LOCAL
// utilities stay exposed. executeToolCall also refuses the removed names
// (defense in depth for a stale/cached tool list).
const LOCAL_UTILITY_TOOLS = UTILITY_TOOLS.filter((t) =>
  ["calculate", "generate_password"].includes(t.function.name),
);

const REMOVED_EXTERNAL_TOOLS = new Set([
  "web_search",
  "translate_text",
  "shorten_url",
  "convert_currency",
]);

export const ALWAYS_TOOLS = [
  ...BRIEFING_TOOLS,
  ...MEETING_TOOLS,
  ...LOCAL_UTILITY_TOOLS,
  ...MEMORY_TOOLS,
  ...SKILL_TOOLS,
  DOSSIER_TOOL,
  TEAM_AVAILABILITY_TOOL,
  TIME_TOOL,
];

// The full tool surface. NOTE: importing this does NOT grant the agent these
// tools. The autonomous agent only receives mutating tools when the user has
// explicitly opted into AUTO mode (see autonomous-agent.ts — SUGGEST, the
// default, hands the model read-only tools and propose_action only). The
// FLOOR_ACTIONS (send_email / delete_permanent / forward_external) are refused
// without a verified ActionReceipt by the central guard in executeToolCall,
// regardless of mode. Of those, only send_email is wired as a callable tool
// today; the guard keeps the other two fail-closed until their cases land.
export const ALL_TOOLS = [...ALWAYS_TOOLS, ...GOOGLE_TOOLS];

/**
 * Return tools available for a given user plan.
 * Filters out tools that require features not included in the plan.
 * @param hasGoogle - whether user has Google OAuth connected
 * @param plan - user's billing plan (FREE, PRO, TEAM, ENTERPRISE)
 */
export function getToolsForPlan(hasGoogle: boolean, plan: string) {
  const base = hasGoogle ? ALL_TOOLS : [...ALWAYS_TOOLS];
  return base.filter((tool) => {
    const featureKey = TOOL_FEATURE_MAP[tool.function.name];
    // Tools not in the map are always available.
    if (!featureKey) return true;
    return planHasFeature(plan, featureKey);
  });
}

/**
 * Check if a specific tool call is allowed for a plan.
 * Used by autonomous agent and tool executor to reject gated calls at runtime.
 */
export function isToolAllowedForPlan(toolName: string, plan: string, role?: string): boolean {
  const featureKey = TOOL_FEATURE_MAP[toolName];
  if (!featureKey) return true;
  return planHasFeature(plan, featureKey, role);
}

/** Basic string guard — returns trimmed string or throws (the message names the parameter only). */
function requireString(val: unknown, name: string): string {
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new ToolValidationError(`Missing or invalid parameter: ${name}`);
  }
  return val.trim();
}

/** The optional `account` (inbox) selector of the mail read tools; any other value is ignored. */
function accountOption(args: Record<string, unknown>): { account?: string } {
  const account = typeof args.account === "string" ? args.account.trim() : "";
  return account && account.length <= 320 ? { account } : {};
}

/** Clamp numeric arg to a safe range */
function safeInt(val: unknown, fallback: number, max: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.round(n), max);
}

// FloorReceiptRequiredError lives in floor-receipt-error.ts so tool-failure.ts
// can match it with `instanceof` without importing this module.
export { FloorReceiptRequiredError };

/**
 * Server-side context for a call. Never derived from tool args, so a model
 * cannot set it.
 */
export interface ExecuteToolCallOptions {
  /**
   * How a successful send_email is labelled in SentMessage. Defaults to
   * "approved" (the user approved these exact bytes); the auto-reply path
   * passes "auto_reply".
   */
  sentOrigin?: Extract<SentOrigin, "approved" | "auto_reply">;
  /**
   * The per-contact consent an unattended send relied on (epic #1844),
   * stamped on its SentMessage. Server-side only, like sentOrigin.
   */
  autonomyGrantId?: string;
  /**
   * The PendingAction this call replays, set only by the action outbox from
   * its own row (server data, never model output). A calendar change runs only
   * when it names an action the user approved (approvedActionMatches).
   */
  approvedActionId?: string;
  /**
   * The approved reply belongs in the conversation of the mail it answers, and that mail was named
   * by the server, not by a model (support-reply/, checked by action-outbox.ts). A desk finds its
   * case by the conversation. Outside the hashed bytes, like every threading value.
   */
  threadReply?: boolean;
  /** The reply ends its matter (support-reply/): recorded, so that nobody waits for an answer. */
  closesMatter?: boolean;
}

/** In-band refusal for a calendar change with no matching approval; never retried. */
const APPROVAL_REQUIRED_RESULT = JSON.stringify({
  error: "Tool refused: this action runs only after the user approves it in Klorn.",
  code: "ACTION_REFUSED",
});

/** The stored arguments as an object, or null when they cannot be read. */
function storedToolArgs(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Did the user approve exactly this call? Only the approve route moves a
 * PendingAction to EXECUTED (chat-pending-actions.ts, in the same transaction
 * that queues it), so this user's EXECUTED row for this tool, holding these
 * arguments byte for byte (key order aside), is the approval. A missing id, or
 * any mismatch, is no approval.
 */
async function approvedActionMatches(
  userId: string,
  toolName: string,
  args: Record<string, unknown>,
  approvedActionId: string | undefined,
): Promise<boolean> {
  if (!approvedActionId) return false;
  const action = await prisma.pendingAction.findFirst({
    where: { id: approvedActionId, userId, toolName, status: "EXECUTED" },
    select: { toolArgs: true },
  });
  if (!action) return false;
  const approved = storedToolArgs(action.toolArgs);
  if (approved === null || typeof approved !== "object") return false;
  return stableStringify(approved) === stableStringify(args);
}

export async function executeToolCall(
  userId: string,
  functionName: string,
  args: Record<string, unknown>,
  receipt?: ActionReceipt | null,
  opts: ExecuteToolCallOptions = {},
): Promise<string> {
  const raw = await executeToolCallInternal(userId, functionName, args, receipt ?? null, opts);
  return capToolResult(raw);
}

async function executeToolCallInternal(
  userId: string,
  functionName: string,
  args: Record<string, unknown>,
  receipt: ActionReceipt | null,
  opts: ExecuteToolCallOptions,
): Promise<string> {
  try {
    // Central floor guard — fail closed for every FLOOR_ACTION before the
    // switch runs. send_email re-verifies the payloadHash in its own case;
    // the other floor actions (delete_permanent / forward_external) are not
    // wired as tool cases yet, so this is what stops them from falling
    // through to the default branch and "succeeding" with no receipt. A
    // future case for them cannot ship a receipt-less side-effect path.
    if (isFloorAction(functionName) && !receipt) {
      throw new FloorReceiptRequiredError(functionName);
    }

    // A calendar change runs only for an action the user approved, whoever
    // asks: an agent loop, chat, MCP or any later caller. Before anything is
    // read or written.
    if (
      APPROVAL_REQUIRED_TOOLS.has(functionName) &&
      !(await approvedActionMatches(userId, functionName, args, opts.approvedActionId))
    ) {
      return APPROVAL_REQUIRED_RESULT;
    }

    // Removed external tools — refuse even if a stale/cached tool list still
    // offers them: user-derived content must never leave for third-party
    // endpoints (see REMOVED_EXTERNAL_TOOLS above).
    if (REMOVED_EXTERNAL_TOOLS.has(functionName)) {
      return JSON.stringify({
        error: `${functionName} is not available: Klorn's assistant works only on your mail, calendar, and tasks — it does not access the web or external services.`,
      });
    }
    switch (functionName) {
      case "list_emails":
        return JSON.stringify(
          await listEmails(
            userId,
            safeInt(args.max_results, 10, 50),
            typeof args.query === "string" ? args.query : undefined,
            accountOption(args),
          ),
        );
      case "read_email":
        return JSON.stringify(
          await readEmail(userId, requireString(args.email_id, "email_id"), accountOption(args)),
        );
      case "read_thread":
        return JSON.stringify(
          await readThread(userId, requireString(args.email_id, "email_id"), accountOption(args)),
        );
      case "sender_context": {
        const sender = requireString(args.sender_email, "sender_email").trim().toLowerCase();
        if (!sender.includes("@")) {
          return JSON.stringify({ error: "sender_email must be a bare email address." });
        }
        // The app language lives in the client; the notification language is the
        // nearest the server knows. It only matters when nothing is cached yet.
        const language = await getUserNotificationLanguage(userId);
        const dossier = await getSenderDossier(userId, sender, language, { anyLanguage: true });
        if (!dossier) {
          return JSON.stringify({ error: "No AI provider is configured for this account." });
        }
        if (dossier.emailCount === 0) {
          return JSON.stringify({ info: "No stored mail with this sender yet." });
        }
        return JSON.stringify(dossier);
      }
      case "send_email": {
        const to = requireString(args.to, "to");
        const subject = requireString(args.subject, "subject");
        const body = requireString(args.body, "body");
        // Floor: refuse to execute without a verified receipt. The receipt's
        // payloadHash must match a fresh hash of the bytes about to leave.
        if (!receipt) throw new FloorReceiptRequiredError("send_email");
        verifyReceipt(receipt, {
          action: "send_email",
          currentPayloadHash: sendEmailPayloadHash({ to, subject, body }),
        });
        // Send from the RIGHT account: a reply to mail that arrived on a linked
        // secondary inbox must go out via that inbox's Gmail client, not the
        // primary. Resolve the source row server-side (never trust the model
        // for the account) — mirrors the mark_read case below. Sent bytes are
        // unchanged, so the floor receipt (hashed over {to,subject,body}) still
        // matches. A draft from chat carries the account the server chose for it
        // (from_inbox, chat-send-account.ts), for a mail with no stored row.
        const inReplyToId =
          typeof args.in_reply_to_email_id === "string" ? args.in_reply_to_email_id : undefined;
        const source = inReplyToId
          ? await prisma.emailMessage.findFirst({
              where: { userId, OR: [{ id: inReplyToId }, { gmailId: inReplyToId }] },
              select: { linkedInboxAccountId: true, gmailId: true, threadId: true },
            })
          : null;
        const chosen = storedInbox(args);
        const linkedInboxAccountId = (source ? source.linkedInboxAccountId : chosen) ?? undefined;
        // An unattended reply (sentOrigin is set by the trusted caller, never by
        // tool args) answers the user's own source mail or nothing.
        const unattended = opts.sentOrigin === "auto_reply";
        if (unattended && !source) {
          return JSON.stringify({ error: "The mail being answered no longer exists." });
        }
        // The answered mail is gone, and with it (its account was disconnected) the
        // only word on where the reply belongs: never the main account in its place.
        if (inReplyToId && !source && !chosen) {
          return JSON.stringify({
            error: "The mail being answered no longer exists, so its account is not known.",
          });
        }
        const problem = chosen ? await linkedAccountProblem(userId, chosen) : null;
        if (problem) return JSON.stringify({ error: problem });
        const actions = await mailActionsFor(userId, linkedInboxAccountId ?? null);
        // Only an unattended reply threads here: its source id comes from the
        // server's own sweep, not from a model, so it is no agent-supplied reply
        // context (A4 rule, docs/providers/unified-platform-plan.md) and the v1
        // receipt hash stays {to, subject, body}. RFC 3834 §3.1.5 wants the
        // reply in the original conversation, and §5 wants it marked.
        // An agent's send stays unthreaded and unmarked (outlook-reply-floor.test.ts).
        const unattendedOptions =
          unattended && source
            ? {
                ...(await resolveReplyThreading(actions, userId, source)),
                autoSubmitted: "auto-replied" as const,
              }
            : opts.threadReply && source
              ? await resolveReplyThreading(actions, userId, source)
              : {};
        const sent = await actions.sendEmail(userId, to, subject, body, [], {
          ...unattendedOptions,
          linkedInboxAccountId,
        });
        // A reply that went out (agent or auto mode) flips the source row's
        // reply chip to "replied". Only on success — a refused send is not
        // an answer.
        if (inReplyToId && !("error" in sent) && !("unsupported" in sent)) {
          await markEmailReplied(userId, inReplyToId);
        }
        // Label the send in one write, so the Sent-folder scan never records
        // an auto reply as mail the user wrote. The mail has already left:
        // a bookkeeping failure must never surface as a send error, or the
        // caller would retry and send it twice.
        if ("success" in sent && sent.success && sent.messageId) {
          try {
            await recordSentMessage(userId, {
              gmailId: sent.messageId,
              threadId: sent.threadId ?? null,
              to,
              subject,
              sentAt: new Date(),
              inbox: linkedInboxAccountId ?? "primary",
              origin: opts.sentOrigin ?? "approved",
              ...(opts.autonomyGrantId ? { autonomyGrantId: opts.autonomyGrantId } : {}),
              ...(opts.closesMatter ? { closesMatter: true } : {}),
            });
          } catch (err) {
            captureDbFailure("[TOOL-EXECUTOR] sent-record failed", err, {
              tags: { scope: "tool-executor.sent-record" },
              extra: { userId },
            });
          }
        }
        return JSON.stringify(sent);
      }
      case "classify_emails":
        return JSON.stringify(await classifyEmails(userId, safeInt(args.max_results, 10, 100)));
      case "mark_read": {
        // Resolve the row so we mark-read on the RIGHT account: a message synced
        // from a linked secondary inbox must be acted on via that inbox's client.
        const emailId = requireString(args.email_id, "email_id");
        const row = await findUserEmail(userId, emailId, {
          gmailId: true,
          linkedInboxAccountId: true,
          isRead: true,
        });
        const actions = await mailActionsFor(userId, row?.linkedInboxAccountId ?? null);
        const marked = await actions.markAsRead(
          userId,
          row?.gmailId ?? emailId,
          row?.linkedInboxAccountId,
        );
        // Whether the mail was unread before, as Klorn's copy knew it: a receipt
        // undo (agentcore/receipt-undo.ts) restores unread only then. Unknown (no
        // row) is left out, and a failure is passed on unchanged.
        return JSON.stringify(
          "success" in marked && marked.success && row
            ? { ...marked, wasUnread: !row.isRead }
            : marked,
        );
      }
      case "list_events":
        return JSON.stringify(await listEvents(userId, safeInt(args.max_results, 10, 200)));
      case "team_availability": {
        if (!teamAvailabilityOpenTo(userId)) {
          return JSON.stringify({
            error: "Team mode is not part of the current plan.",
            code: "TEAM_REQUIRED",
          });
        }
        // Dedicated throttle (security review 2026-08-20): chat's generic
        // caps still allowed thousands of free/busy probes per minute.
        if (!consumeTeamAvailabilityBudget(userId)) {
          return JSON.stringify({
            error: "Too many availability checks — try again in a minute.",
          });
        }
        const resolved = await teamAvailabilityMembers(userId, args);
        if ("error" in resolved) return JSON.stringify(resolved);
        const { members } = resolved;
        if (members.length === 0) {
          return JSON.stringify({ error: "Provide team_name (a saved team) or a members list." });
        }
        const result = await getTeamAvailability(
          userId,
          members,
          requireString(args.window_start, "window_start"),
          requireString(args.window_end, "window_end"),
          safeInt(args.duration_minutes, 60, 480),
        );
        return JSON.stringify(result);
      }
      case "create_event": {
        const evSummary = requireString(args.summary, "summary");
        const evStart = requireString(args.start_time, "start_time");
        const evEnd = requireString(args.end_time, "end_time");

        // Dedup: check if a similar event already exists within ±30 min
        const evStartDate = new Date(evStart);
        const dupCheck = await prisma.calendarEvent.findFirst({
          where: {
            userId,
            // Primary and LOCAL rows only, flag on or off: a linked calendar's
            // event is a read-only mirror, so it is no duplicate to point the model
            // at. The conflict check below still covers linked calendars.
            sourceAccountId: null,
            startTime: {
              gte: new Date(evStartDate.getTime() - 30 * 60_000),
              lte: new Date(evStartDate.getTime() + 30 * 60_000),
            },
          },
        });
        if (dupCheck) {
          return JSON.stringify({
            skipped: true,
            // The title is external content (an invite's author wrote it).
            message: `이미 같은 시간대에 이벤트가 있습니다: ${wrapUntrusted(dupCheck.title, "calendar:summary")} (${dupCheck.startTime.toISOString()})`,
            existingEventId: dupCheck.id,
          });
        }

        // Conflict check: the ±30min dedup above only catches re-booking the
        // SAME slot twice — a real double-book (an existing event that merely
        // overlaps) sailed straight through into createEvent(), because
        // check_calendar_conflicts was only ever a separate, optional tool the
        // model could choose to call first. It wasn't required to, so it
        // didn't (customer-reported double-booking, #743). Enforce it here so
        // booking is impossible without checking, instead of relying on the
        // model remembering a second tool call. checkConflicts' HANDLED
        // failure modes (Google not connected, bad time range — returned as
        // {error}, see calendar.ts) fail OPEN — createEvent() below surfaces
        // the same underlying problem itself. An UNEXPECTED exception (a
        // genuine Google API error) is not caught here; it propagates to this
        // function's outer catch and aborts the whole call without booking —
        // effectively fail-closed for that case, which is fine, just not
        // "open" in the same sense. Only a genuine detected conflict returns
        // the skipped result below.
        const conflictCheck = await checkConflicts(userId, evStart, evEnd);
        if ("hasConflicts" in conflictCheck && conflictCheck.hasConflicts) {
          return JSON.stringify({
            skipped: true,
            message: conflictCheck.message,
            // No title of a linked (work) calendar's event reaches the model.
            conflicts: withoutLinkedTitles(conflictCheck.conflicts),
          });
        }

        const evResult = await createEvent(
          userId,
          evSummary,
          evStart,
          evEnd,
          args.description as string | undefined,
          args.location as string | undefined,
        );

        // Refuse to create a local row when Google insert failed. Otherwise
        // we end up with an orphan row whose startTime is whatever string
        // the LLM produced, with no way to reconcile against the source of
        // truth. The 2026-06-04 +13h shift was a direct consequence of
        // these orphans — Klorn showed agent-fabricated times that were
        // never in Google.
        if ("error" in evResult) {
          return JSON.stringify(evResult);
        }

        const evGoogleId =
          "eventId" in evResult && evResult.eventId ? (evResult.eventId as string) : null;

        // Use Google's canonical timestamps for local DB. These are what
        // Google actually stored after applying its own offset/timeZone
        // resolution, so they round-trip through subsequent syncs cleanly.
        // Fall back to the LLM input only if Google didn't echo back a
        // dateTime (rare; defensive).
        const canonicalStart =
          "canonicalStart" in evResult && typeof evResult.canonicalStart === "string"
            ? evResult.canonicalStart
            : evStart;
        const canonicalEnd =
          "canonicalEnd" in evResult && typeof evResult.canonicalEnd === "string"
            ? evResult.canonicalEnd
            : evEnd;
        const localEvent = await prisma.calendarEvent.create({
          data: {
            userId,
            title: evSummary,
            description: (args.description as string) || null,
            startTime: new Date(canonicalStart),
            endTime: new Date(canonicalEnd),
            location: (args.location as string) || null,
            googleId: evGoogleId,
            // C1 dual-write: a Google id makes the row GOOGLE, none makes it LOCAL.
            ...eventSourceForGoogleId(evGoogleId),
          },
        });
        await upsertAttentionForCalendarEvent(localEvent);

        return JSON.stringify(evResult);
      }
      case "delete_event":
        return JSON.stringify(await deleteEvent(userId, requireString(args.event_id, "event_id")));
      case "check_calendar_conflicts":
        return JSON.stringify(
          await checkConflicts(
            userId,
            requireString(args.start_time, "start_time"),
            requireString(args.end_time, "end_time"),
          ),
        );
      case "generate_briefing": {
        const { createDailyBriefingDelivery } = await import("../pim/briefing.js");
        const { briefing, note, notification, reused } = await createDailyBriefingDelivery(userId);
        return JSON.stringify({ briefing, note, notification, reused });
      }
      case "get_current_time": {
        // The user's zone, never a fixed KST (D3): a Los Angeles user's
        // "tomorrow" is Los Angeles' tomorrow.
        const now = new Date();
        const { getUserTimeZone } = await import("../user-timezone.js");
        const { offsetStringFor } = await import("../time-zone.js");
        const timeZone = await getUserTimeZone(userId);
        const offset = offsetStringFor(now, timeZone);
        const wall = new Intl.DateTimeFormat("sv-SE", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23",
        })
          .format(now)
          .replace(" ", "T");
        return JSON.stringify({
          time_zone: timeZone,
          local: `${wall}${offset}`,
          formatted: now.toLocaleString("en-US", {
            timeZone,
            dateStyle: "full",
            timeStyle: "short",
          }),
          day_of_week: now.toLocaleDateString("en-US", { weekday: "long", timeZone }),
          utc: now.toISOString(),
        });
      }
      case "get_upcoming_meetings": {
        // The summary is external content; the reminder scheduler reads the same
        // function for a notification the user sees, so the wrap is applied here.
        const meetings = await getUpcomingMeetings(userId);
        return JSON.stringify(
          meetings.map((meeting) => ({
            ...meeting,
            summary: wrapUntrusted(meeting.summary, "calendar:summary"),
            // The link can be lifted from the description, and attendees are addresses
            // an invite's author chose: both external content.
            meetingLink:
              meeting.meetingLink === null
                ? null
                : wrapUntrusted(meeting.meetingLink, "calendar:meeting-link"),
            attendees: meeting.attendees.map((a) => wrapUntrusted(a, "calendar:attendee")),
          })),
        );
      }
      case "join_meeting":
        // The link was handed to the model wrapped; a model that copies it verbatim
        // must still get a joinable URL (the host allowlist still applies).
        return JSON.stringify(
          await joinMeeting(stripUntrusted(requireString(args.meeting_link, "meeting_link"))),
        );
      case "summarize_meeting":
        return JSON.stringify(
          await summarizeMeeting(
            userId,
            requireString(args.title, "title"),
            requireString(args.notes, "notes"),
            (args.attendees as string[]) || [],
          ),
        );
      case "calculate":
        return JSON.stringify(calculate(requireString(args.expression, "expression")));
      case "generate_password":
        return JSON.stringify(generatePassword(safeInt(args.length, 16, 64)));
      case "remember":
        return await remember(
          userId,
          requireString(args.type, "type"),
          requireString(args.key, "key"),
          requireString(args.content, "content"),
        );
      case "recall":
        return await recall(
          userId,
          args.query as string | undefined,
          args.type as string | undefined,
        );
      case "forget":
        return await forget(
          userId,
          requireString(args.key, "key"),
          requireString(args.type, "type"),
        );
      case "record_skill": {
        const skillKey = requireString(args.key, "key");
        const skillName = requireString(args.name, "name");
        const skillPrompt = requireString(args.prompt, "prompt");
        const recorded = await prisma.skill.upsert({
          where: { userId_key: { userId, key: skillKey } },
          create: {
            userId,
            key: skillKey,
            name: skillName,
            description: "Auto-recorded from repeated usage pattern",
            prompt: skillPrompt,
          },
          update: { name: skillName, prompt: skillPrompt },
        });
        return JSON.stringify({ ok: true, key: recorded.key, name: recorded.name });
      }
      case "execute_skill":
        return JSON.stringify(
          await executeSkill(
            userId,
            requireString(args.skill_name, "skill_name"),
            (args.variables as Record<string, string>) || undefined,
          ),
        );
      case "list_skills":
        return JSON.stringify(await listUserSkills(userId));
      default:
        return JSON.stringify({ error: `Unknown function: ${functionName}` });
    }
  } catch (err) {
    // Floor refusals bubble up to the caller (e.g. the /approve route) so
    // the PendingAction can be rolled back to FAILED and the audit row
    // captures the verify failure. Wrapping these in a tool-result string
    // would let the LLM read "execution failed" and silently move on,
    // which is the exact silent-failure mode the floor is meant to refuse.
    if (
      err instanceof FloorReceiptRequiredError ||
      err instanceof ActionReceiptMismatchError ||
      err instanceof ActionReceiptSchemaError
    ) {
      // Floor refusal is a security event — log a console signal too, since
      // captureError is a no-op without a Sentry DSN (CI, local dev) and a
      // refused irreversible action must never be invisible.
      console.warn(`[FLOOR] refused "${functionName}": ${err.message}`);
      captureError(err, {
        tags: { area: "tool_executor", tool: functionName, scope: "floor_refusal" },
        extra: { userId, argKeys: Object.keys(args) },
      });
      throw err;
    }
    // The model gets the failure's classification as the tool result, and
    // Sentry gets facts only. LLM-backed tools (sender_context,
    // summarize_meeting) throw provider errors that can quote mail, a Prisma
    // error renders other rows' values, and every tool runs on model-written
    // arguments that an error message can echo — read back by the model, any
    // of those is a prompt-injection channel (tool-failure.ts).
    captureLlmFailure("Agent tool failed", err, {
      tags: { area: "tool_executor", tool: functionName },
      extra: { userId, argKeys: Object.keys(args) },
    });
    return toolFailureResult(err);
  }
}
