/**
 * The data-wipe fence: nothing written for an account by work that began
 * before its data was wiped survives the wipe.
 *
 * A wipe (`purgeAllUserData`, DELETE /api/user/me/data) races everything
 * already running for the user:
 *   - a sync holding the token in memory (Gmail calls have no timeout);
 *   - a judge call in the background LLM queue (no cap, no wait limit) that
 *     will upsert an AttentionItem for an email that is gone;
 *   - a timer from the last sign-in.
 * Rows those write after the purge's deletes would outlive the wipe. Two
 * layers close that:
 *
 *   1. In the database, a BEFORE INSERT trigger on every table in
 *      FENCED_MODELS (migration 20261019010000_data_wipe_fence) rejects an
 *      insert while the account's wipe is pending (`purgedAt` null) or until
 *      `fenceUntil`. It first takes FOR KEY SHARE on the account row. The wipe
 *      takes FOR UPDATE on that row before it records the wipe, so the two
 *      serialize: an insert that got there first commits before the wipe
 *      starts and is purged with the rest, and one that comes later waits and
 *      then sees the record.
 *   2. In the app, after `fenceUntil`, a Prisma query hook (db.ts) rejects a
 *      write from any work that began before `fenceUntil` (work-context.ts),
 *      however late it arrives. The hook reads an in-memory snapshot of the
 *      recent wipes, refreshed in the background (FENCE_REFRESH_MS), never the
 *      database: a read on the write path would need a second pool connection
 *      while the caller may hold the only one in an interactive transaction.
 *      The window in (1) only needs to cover the gap between this check and
 *      its insert plus the snapshot's age.
 *
 * Rows of Message, ConversationSummary and CommitmentPath carry no userId; the
 * owner is their parent's (PARENT_SCOPED_MODELS), for the trigger and the hook
 * alike. Raw INSERTs (email-attachments.ts, email-candidate-intake.ts) bypass
 * the hook; the trigger covers them during the window, and their foreign key
 * to EmailMessage, whose inserts are fenced, after it.
 *
 * New work that begins after `fenceUntil` writes normally. Account deletion
 * needs none of this: deleting the account row is atomic against inserts that
 * reference it.
 */

import { logDbFailure } from "../report-db-failure.js";
import { newWork, workStartedAt } from "../work-context.js";
import { DataWipeFenceError } from "./data-wipe-fence-error.js";

// The error class and its predicate live in a leaf module, so the failure
// reporters can skip a fence rejection without importing this file (which
// reports through them). Re-exported for the fence's own callers.
export {
  DATA_WIPE_FENCE_MARKER,
  DATA_WIPE_FENCE_SQLSTATE,
  DataWipeFenceError,
  isDataWipeFenceError,
} from "./data-wipe-fence-error.js";

/** Fence window after the purge commits; far above the snapshot's refresh plus a pool wait. */
export const DATA_WIPE_FENCE_MS = 5 * 60_000;

/** Background refresh of the snapshot of recent wipes. */
export const FENCE_REFRESH_MS = 30_000;
/** A snapshot older than this is refreshed from the write path (not awaited), as a fallback. */
const FENCE_STALE_MS = 4 * 60_000;

/** Tables whose inserts the fence rejects: the account's data, and its grants. */
export const FENCED_MODELS = [
  // Grants: a re-link during the fence would start a sync whose writes fail.
  "UserToken",
  "LinkedInboxAccount",
  "LinkedCalendarAccount",
  "LinkedDriveAccount",
  // An app connected over MCP OAuth. The app's server redeems the code, up to
  // two minutes after the user approved; a code approved before a wipe must not
  // connect the app after it.
  "McpOAuthGrant",
  // Mail and what is derived from it.
  "EmailMessage",
  "EmailAttachment",
  "EmailProcessingLog",
  "EmailLabelFeedback",
  "CandidateIntake",
  "ImapMovedMessage",
  "SentMessage",
  "SendReceipt",
  "AttentionItem",
  "DecisionLabel",
  "AttentionFacts",
  // Slack (docs/providers/slack.md): an event landing during a wipe must not
  // re-create the user's Slack data or connection.
  "SlackConnection",
  "SlackEpisode",
  "SlackMessage",
  // KakaoTalk import (docs/providers/kakaotalk-import.md): a processing pass
  // running during a wipe must not re-create the import or its message text.
  "KakaoImport",
  "KakaoImportMessage",
  // Mail cleanup actions (docs/design/mail-cleanup-actions.md): an action or its
  // background run during a wipe must not re-create the ledger.
  "MailActionPlan",
  "MailActionBatch",
  "MailActionItem",
  // Sender block (PR4): a block written during a wipe must not re-create it.
  "SenderBlock",
  // Auto-tidy shadow: a sweep running during a wipe must not re-create its rows.
  "MailTidyShadow",
  // Auto-tidy senders: a sweep running during a wipe must not re-create them.
  "MailTidySender",
  // Kept coupons: a mail read during a wipe must not re-create the row.
  "KeptCoupon",
  "KeptBill",
  // Profile photo: an upload running during a wipe must not re-create the row.
  "ProfilePhoto",
  "LearnedRule",
  "SenderTrait",
  "SenderLabel",
  "ScreenerDecision",
  "ContactDossier",
  "ThreadBrief",
  "Commitment",
  "CommitmentActionReceipt",
  "FeedbackEvent",
  "FeedbackPolicyPreference",
  "CalibrationSnapshot",
  "WorkContextSnapshot",
  // Calendar and files.
  "CalendarEvent",
  "ContactCoAttendance",
  "CoAttendanceMeeting",
  "DriveFile",
  "DriveFileSummary",
  "DriveSummaryUsage",
  // The assistant's and the user's own records.
  "Conversation",
  "Task",
  "Note",
  "Reminder",
  "Contact",
  "ContactTrustScore",
  "ContactEngagementScore",
  "Team",
  "Memory",
  "Skill",
  "ActivatedPlaybook",
  "EmailRule",
  "PendingAction",
  "ActionOutbox",
  // Undo send (MAIL_V3): a message held for its undo window, with its content.
  "HeldSend",
  "AgentLog",
  "McpWriteAudit",
  // What the user was told.
  "Notification",
  "PushDeliveryLog",
  "PushRingEvent",
  "PhoneEscalation",
] as const;

/**
 * User-scoped tables the fence leaves alone, each for a reason. Sign-in writes
 * the first group, so fencing them would lock the user out right after a wipe.
 */
export const UNFENCED_MODELS: Record<string, string> = {
  Device: "the sign-in session",
  UserIdentity: "sign-in methods, kept by the wipe",
  KlornAddress:
    "the account's Klorn address, kept by the wipe; the claim writes it, never mail work",
  AutomationConfig: "account settings; sign-in upserts them, with defaults and no mail data",
  DevicePushToken: "device registration at sign-in, no mail data",
  PushSubscription: "browser push registration, no mail data",
  ApiKey: "revoked by the wipe; a key created afterwards is an account action",
  McpOAuthToken:
    "digests only; the wipe deletes them, and a new one needs its grant row, whose insert is fenced",
  TokenUsage: "usage counts, no content; the wipe deletes them, new usage must still be recorded",
  LlmCostLedger: "the daily spend cap itself",
  LlmUsageLog: "usage counts, no content; the wipe deletes them, new usage must still be recorded",
  AnalyticsEvent:
    "no mail content. Product analytics are written inline by requests; the background writers (mail/quote-request-model-queue.ts, mail/told-totals.ts) and the close reasons (mail/customer-reply-closed-log.ts) check the wipe themselves before each write (account-write-check.ts)",
  PmfResponse: "a survey answer the user typed, not derived from mail",
  StoragePurge: "the stored-object purge queue, written by the wipe itself",
  DataWipe: "the fence's own record",
  DataExportAudit:
    "an export the user started: format, outcome and counts, no mail data; the wipe deletes it",
  RuleChangeAudit:
    "a rules apply the user made: counts and a text hash, no mail data; the wipe deletes it",
  AiLimitAudit:
    "who set the account's AI limit: ids and amounts, no mail data; the wipe keeps the limit and its record",
  SendClaim:
    "an in-flight Send's claim (mail id + payload hash), released once its receipt is written; that receipt insert is fenced",
  FreeSendSlot:
    "how many people a Free user's mail went to and when, no address and no content; the daily send limit itself, so the wipe keeps the last day",
  WeeklyTaste:
    "how often a Free account used a weekly taste, no mail data; the limit itself, so the wipe keeps this week",
  ExtraUsagePurchase:
    "a purchase of extra AI usage (Paddle's transaction id and an amount), no mail data; the wipe keeps what was paid for",
  OrgMembership: "organization membership, an account relationship with no mail data",
  AvailabilityGrant: "the free/busy consent the user sets, no mail data; the wipe resets it",
  ContactAutonomyGrant:
    "per-contact consent the user sets (an address they approved), no mail data; the wipe deletes it",
};

/** Fenced tables without a userId: the owner is the parent row's. */
export const PARENT_SCOPED_MODELS: Record<string, { parent: string; key: string }> = {
  Message: { parent: "Conversation", key: "conversationId" },
  ConversationSummary: { parent: "Conversation", key: "conversationId" },
  CommitmentPath: { parent: "Commitment", key: "commitmentId" },
};

export interface DataWipeState {
  purgedAt: Date | null;
  fenceUntil: Date | null;
}

type FenceLoader = () => Promise<Array<DataWipeState & { userId: string }>>;
type ParentOwnerResolver = (parent: string, id: string) => Promise<string | null>;

let loadFences: FenceLoader | null = null;
let resolveParentOwner: ParentOwnerResolver | null = null;
let snapshot = new Map<string, DataWipeState>();
let loadedAt = 0;
let loading: Promise<void> | null = null;

/** db.ts wires these to the unextended client, so the check never recurses. */
export function setDataWipeSources(sources: {
  load: FenceLoader | null;
  parentOwner: ParentOwnerResolver | null;
}): void {
  loadFences = sources.load;
  resolveParentOwner = sources.parentOwner;
  snapshot = new Map();
  loadedAt = 0;
  loading = null;
}

/** Reload the snapshot of recent wipes now; single-flight. */
export function refreshDataWipes(): Promise<void> {
  if (!loadFences) return Promise.resolve();
  const load = loadFences;
  loading ??= load()
    .then((rows) => {
      snapshot = new Map(
        rows.map((row) => [row.userId, { purgedAt: row.purgedAt, fenceUntil: row.fenceUntil }]),
      );
      loadedAt = Date.now();
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

let refreshTimer: ReturnType<typeof setInterval> | null = null;

/** Keep the snapshot fresh in the background (index.ts starts it at boot). */
export function startDataWipeRefresh(): void {
  if (refreshTimer) return;
  const refresh = () =>
    refreshDataWipes().catch((err: unknown) => {
      logDbFailure("[DATA-WIPE] Could not refresh the wipe snapshot", err, { level: "error" });
    });
  void refresh();
  refreshTimer = setInterval(newWork(refresh), FENCE_REFRESH_MS);
  refreshTimer.unref?.();
}

export function stopDataWipeRefresh(): void {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}

/** The wipe records its own state here at once, ahead of the next refresh. */
export function rememberDataWipe(userId: string, state: DataWipeState): void {
  snapshot = new Map(snapshot).set(userId, state);
}

/** Whether a wipe forbids work that began at `startedAt` to write for the account. */
export function dataWipeBlocks(state: DataWipeState, startedAt: Date): boolean {
  if (state.purgedAt === null) return true;
  return state.fenceUntil !== null && startedAt < state.fenceUntil;
}

/**
 * A stale snapshot is refreshed, but never awaited here: awaiting would put a
 * database read on the write path (the starvation in the header). Until the
 * refresh lands, the trigger covers any wipe from the last FENCE window.
 */
function refreshIfStale(): void {
  if (loadFences && Date.now() - loadedAt > FENCE_STALE_MS) {
    refreshDataWipes().catch((err: unknown) => {
      logDbFailure("[DATA-WIPE] Could not refresh the wipe snapshot", err, { level: "error" });
    });
  }
}

/** Throws DataWipeFenceError when the current work may not write for `userId`. */
export async function assertWorkMayWrite(userId: string): Promise<void> {
  refreshIfStale();
  const state = snapshot.get(userId);
  if (state && dataWipeBlocks(state, workStartedAt())) throw new DataWipeFenceError();
}

/** True when some recorded wipe could reject a write from the current work. */
function anyWipeBlocksThisWork(): boolean {
  const startedAt = workStartedAt();
  for (const state of snapshot.values()) if (dataWipeBlocks(state, startedAt)) return true;
  return false;
}

const FENCED_OPERATIONS = new Set(["create", "createMany", "createManyAndReturn", "upsert"]);
const FENCED = new Set<string>(FENCED_MODELS);

function ownerOf(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const record = data as { userId?: unknown; user?: { connect?: { id?: unknown } } };
  if (typeof record.userId === "string") return record.userId;
  const connected = record.user?.connect?.id;
  return typeof connected === "string" ? connected : null;
}

function rowsOf(operation: string, args: unknown): unknown[] {
  const input = (args ?? {}) as { data?: unknown; create?: unknown };
  if (operation === "upsert") return [input.create];
  return Array.isArray(input.data) ? input.data : [input.data];
}

/**
 * The accounts a top-level insert writes for, when its model is fenced. A
 * nested create (through another model's relation) is not seen here; the
 * trigger still covers it during the window.
 */
export function fencedWriteOwners(model: string, operation: string, args: unknown): string[] {
  if (!FENCED.has(model) || !FENCED_OPERATIONS.has(operation)) return [];
  const owners = new Set<string>();
  for (const row of rowsOf(operation, args)) {
    const owner = ownerOf(row);
    if (owner) owners.add(owner);
  }
  return [...owners];
}

/**
 * The write check the query hook runs. Cheap when no recorded wipe could
 * reject this work, which is nearly always: then no owner is resolved at all.
 */
export async function assertFencedWriteAllowed(
  model: string,
  operation: string,
  args: unknown,
): Promise<void> {
  if (!FENCED_OPERATIONS.has(operation)) return;
  const scoped = PARENT_SCOPED_MODELS[model];
  if (!FENCED.has(model) && !scoped) return;
  refreshIfStale();
  if (!anyWipeBlocksThisWork()) return;
  if (!scoped) {
    for (const owner of fencedWriteOwners(model, operation, args)) await assertWorkMayWrite(owner);
    return;
  }
  for (const row of rowsOf(operation, args)) {
    const parentId =
      row && typeof row === "object" ? (row as Record<string, unknown>)[scoped.key] : null;
    if (typeof parentId !== "string" || !resolveParentOwner) continue;
    const owner = await resolveParentOwner(scoped.parent, parentId);
    if (owner) await assertWorkMayWrite(owner);
  }
}
