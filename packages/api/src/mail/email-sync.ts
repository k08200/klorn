/**
 * Email Sync & AI Summarization Service
 *
 * Handles:
 * 1. Gmail → DB sync (persist emails locally for search/thread/AI)
 * 2. AI-powered summarization + classification
 * 3. Thread grouping by Gmail threadId
 * 4. Incremental sync (only fetch new emails)
 */

import { Prisma } from "@prisma/client";
import { type gmail_v1, google } from "googleapis";
import { scopeLinkedInboxes } from "../billing/mail-sync-scope.js";
import { MULTI_INBOX_SYNC_ENABLED } from "../config.js";
import { prisma } from "../db.js";
import { endIfBrokenOff, endIfStopping, isBackgroundStopped } from "../handover/stop-signal.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { persistGmailEmail } from "../judge/email-firewall.js";
import { spamIntakeEnabled } from "../ops/feature-flags.js";
import { effectivePlan } from "../org/effective-tier.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { resolveUserEmail } from "../resolve-user-email.js";
import { Semaphore } from "../semaphore.js";
import { summarizeUnsummarizedEmails } from "./email-summarize.js";
import {
  getAuthedClient,
  getAuthedInboxAccount,
  getLinkedInboxClients,
  isGoogleAuthError,
  isGoogleNotFoundError,
  markGoogleTokenForReconnect,
  markLinkedInboxForReconnect,
} from "./gmail.js";
import {
  fetchCurrentHistoryId,
  fetchGmailEmailById,
  fetchGmailEmails,
  fetchGmailHistory,
  type GmailLabelEvent,
  type GmailRawEmail,
} from "./gmail-fetch.js";
import { applyHistoryLabelEvents } from "./history-label-sync.js";
import { suppressedProviderIds } from "./mail-action-ledger.js";
import { neverArrived } from "./outgoing-mail.js";
import { noteProviderArchives, type RemovedMail } from "./provider-archives.js";
import { blockedSenderMatcher } from "./sender-block-enforce.js";
import { type StoredMail, storedMails } from "./stored-mails.js";

// Reconcile refreshes read/star status with one messages.get per stored email.
// Bound concurrency so a few-hundred-email mailbox doesn't serialize hundreds of
// round-trips. Same quota headroom as the fetch path (Gmail 250 units/s).
const RECONCILE_CONCURRENCY = 8;
// Cap the per-tick read-status refresh (one Gmail messages.get per row, a write
// only when the row moved) to the most recent N emails. Read/star/label changes
// now arrive every sync as history label events (history-label-sync.ts), so this
// only re-checks the newest rows, e.g. after an event's write failed. Older rows
// rely on the events. It was 500, which asked Gmail ~24k times a day per inbox —
// outbound traffic billed above 5 GB/month.
const RECONCILE_REFRESH_CAP = 50;
// Postgres caps a statement at 65535 bind parameters. Keep any IN / NOT IN list
// well under that; an INBOX larger than this falls back to an in-Node diff so a
// single huge NOT IN can never crash the reconcile.
const INBOX_PARAM_CAP = 10000;
// Spam-lane snapshot bound (SPAM_INTAKE_ENABLED): only the N most recent spam
// messages per sweep. Spam volume is unbounded and each row costs a judge
// pass — the lane exists to catch FALSE POSITIVES, and those are recent by
// definition. Deliberately separate from the INBOX maxResults so spam can
// never starve inbox intake.
const SPAM_FETCH_CAP = 10;

// How deep to snapshot when the stored watermark has aged out of Gmail's ~7-day
// history retention.
//
// The expired branch below already fell back to a snapshot, but it did so with
// the CALLER's maxResults — 30 from the scheduler tick. That is the right depth
// for "what arrived in the last few minutes" and the wrong one for the only
// case that reaches this branch: sync has not succeeded in over a week. The
// founder's own primary Gmail stopped ingesting 2026-07-21 on a dead refresh
// token; reconnecting would have recovered ~30 emails out of a month.
//
// Depth, not a new code path. The messages still flow through persistGmailEmail
// (idempotent) and their judge calls are background-priority, so they queue
// behind backgroundLlmPacer's concurrency and spacing brakes rather than
// bursting the provider's per-minute quota. One tick pays this; the watermark
// re-baselines immediately after, so the next tick is incremental again.
const EXPIRED_WATERMARK_CATCHUP_MAX = 250;

// Persist + firewall (judge/push/backfill) moved to ./email-firewall.js (M3 step 6).
export { backfillEmailAttentionItems, judgeAndMirrorEmail } from "../judge/email-firewall.js";
// extractEmailAddress lives in ./email-address.js; re-export preserved here for
// back-compat (judge-context and tests import it via ./email-sync.js).
export { extractEmailAddress } from "./email-address.js";
// Back-compat barrel: priority/reply classification moved to ./email-priority.js
// (M3 decomposition). External importers and tests still resolve these through
// ./email-sync.js, so re-export them here.
export {
  classifyNeedsReplyFromSignals,
  classifyPriority,
  classifyPriorityDetailed,
  type NeedsReplyClassification,
  type PriorityClassification,
} from "./email-priority.js";
// Auto-reply moved to ./email-reply.js (M3 step 4).
export { checkAutoReplyRules, generateSmartReply } from "./email-reply.js";
// AI summarization moved to ./email-summarize.js (M3 step 2).
export { parseAiSummary, summarizeUnsummarizedEmails } from "./email-summarize.js";
// Thread grouping moved to ./email-threads.js (M3 step 3).
export { type EmailThread, getEmailThreads } from "./email-threads.js";

// ─── Gmail → DB Sync ──────────────────────────────────────────────────────

export async function syncEmailByGmailId(
  userId: string,
  gmailId: string,
  // Set when re-syncing a message that belongs to a LINKED secondary inbox
  // (undo after untrash/unarchive). Fetch + self-detection + the stored tag all
  // use that account; omitted = primary (unchanged behavior).
  linkedInboxAccountId?: string | null,
  // The undo of a mail cleanup action: re-create the row under its old id with
  // no fresh judge (persistGmailEmail `restoreEmailId`). Omitted = unchanged.
  // `keepAgain`: what was kept of the mail went with it, so it is read for that again.
  options: { restoreEmailId?: string; keepAgain?: boolean } = {},
): Promise<{ synced: number; newCount: number; emailId: string; source: "gmail" }> {
  const linked = linkedInboxAccountId
    ? await getAuthedInboxAccount(userId, linkedInboxAccountId)
    : null;
  if (linkedInboxAccountId && !linked) throw new Error("Gmail not connected");

  const rawEmail = await fetchGmailEmailById(userId, gmailId, linked?.client ?? null);
  if (!rawEmail) {
    // A null here for a valid linked client means its token was rejected — flag
    // the inbox for reconnect so a revoked account prompts a re-link.
    if (linkedInboxAccountId) await markLinkedInboxForReconnect(userId, linkedInboxAccountId);
    throw new Error("Gmail not connected");
  }

  const persisted = await persistGmailEmail(userId, rawEmail, {
    userEmail: linked?.email ?? null,
    linkedInboxAccountId: linked?.id ?? null,
    ...(options.restoreEmailId ? { restoreEmailId: options.restoreEmailId } : {}),
    ...(options.keepAgain ? { keepAgain: true } : {}),
  });
  return {
    synced: 1,
    newCount: persisted.isNew ? 1 : 0,
    emailId: persisted.emailId,
    source: "gmail",
  };
}

type LinkedInbox = {
  id: string;
  email: string;
  client: InstanceType<typeof google.auth.OAuth2>;
};

/** Read the account's stored Gmail historyId watermark (null on first sync). */
async function readStoredHistoryId(
  userId: string,
  linkedInbox?: LinkedInbox,
): Promise<string | null> {
  if (linkedInbox) {
    // Scope by userId too (not just the id) so a mismatched (userId, id) pair
    // from a future caller can't read another user's watermark — defense in
    // depth matching getAuthedInboxClient's `{ id, userId }` filter.
    const row = await prisma.linkedInboxAccount.findFirst({
      where: { id: linkedInbox.id, userId },
      select: { historyId: true },
    });
    return row?.historyId ?? null;
  }
  const token = await prisma.userToken.findFirst({
    where: { userId, provider: "google" },
    select: { historyId: true },
  });
  return token?.historyId ?? null;
}

/** Advance the account's stored watermark to a NEW, non-null historyId. */
async function storeHistoryId(
  userId: string,
  historyId: string,
  linkedInbox?: LinkedInbox,
): Promise<void> {
  if (linkedInbox) {
    // updateMany (not update) so we can scope by { id, userId } — a compound
    // non-unique filter — and never advance another user's watermark.
    await prisma.linkedInboxAccount.updateMany({
      where: { id: linkedInbox.id, userId },
      data: { historyId },
    });
    return;
  }
  await prisma.userToken.updateMany({
    where: { userId, provider: "google" },
    data: { historyId },
  });
}

/**
 * Persist a batch of raw emails with per-email isolation. One malformed message
 * (an unparseable Date header, or a P2002 unique race with a concurrent
 * gmail-push sync) must not throw out of the loop and strand every email after
 * it. persistGmailEmail is an idempotent upsert, so an isolated failure is
 * safely re-attempted on the next sync. Returns the count of NEW emails.
 */
async function persistEmailBatch(
  userId: string,
  emails: GmailRawEmail[],
  userEmail: string | null,
  linkedInboxAccountId: string | null,
): Promise<number> {
  let newCount = 0;
  const stored = await storedAmong(userId, emails);
  for (const email of emails) {
    // Ends the sync before the watermark moves: the next process reads the rest again.
    endIfStopping();
    if (neverArrived(email.labels)) continue;
    try {
      const persisted = await persistGmailEmail(userId, email, {
        userEmail,
        linkedInboxAccountId,
        stored: stored.get(email.gmailId),
      });
      if (persisted.isNew) newCount++;
    } catch (err) {
      // console first — captureError is silent without a Sentry DSN (self-host/
      // dev), and the sibling reconcile catch follows the same console discipline.
      logDbFailure("[EMAIL-SYNC] persist failed (gmailId in Sentry extra)", err, {
        ids: { userId },
      });
      captureDbFailure("[EMAIL-SYNC] persist failed (gmailId in Sentry extra)", err, {
        tags: { scope: "email.sync.persist", userId },
        extra: { gmailId: email.gmailId },
      });
    }
  }
  return newCount;
}

/**
 * The stored rows of a batch in one read: the spam sweep lists the same mails every
 * minute. Best effort: without them each mail is looked up on its own.
 */
async function storedAmong(
  userId: string,
  emails: readonly GmailRawEmail[],
): Promise<ReadonlyMap<string, StoredMail>> {
  if (emails.length < 2) return new Map();
  try {
    return await storedMails(
      userId,
      emails.map(({ gmailId }) => gmailId),
    );
  } catch (err) {
    logDbFailure("[EMAIL-SYNC] stored rows of a batch not read", err, { ids: { userId } });
    return new Map();
  }
}

/**
 * Snapshot path: a bounded top-N `messages.list` fetch (first sync or after an
 * expired watermark). Persists, then baselines the watermark from getProfile so
 * the NEXT sync switches to the incremental History path and stops dropping the
 * >N messages a snapshot misses. Returns the sync result.
 */
async function syncSnapshot(
  userId: string,
  maxResults: number,
  query: string | undefined,
  userEmail: string | null,
  linkedInbox: LinkedInbox | undefined,
): Promise<{ synced: number; newCount: number; source: "gmail" }> {
  const rawEmails = await fetchGmailEmails(userId, maxResults, query, linkedInbox?.client);
  if (!rawEmails) {
    // Null for a valid linked client = its token was rejected — flag the inbox so
    // the scheduler/push fan-out surfaces a reconnect prompt instead of retrying a
    // dead inbox silently every tick (merged from the multi-inbox reconnect path).
    if (linkedInbox) await markLinkedInboxForReconnect(userId, linkedInbox.id);
    throw new Error("Gmail not connected");
  }

  const newCount = await persistEmailBatch(userId, rawEmails, userEmail, linkedInbox?.id ?? null);

  // Baseline the watermark ONLY after the snapshot persisted. A search query is
  // not an INBOX baseline, so never re-baseline off a filtered fetch.
  if (!query) {
    const currentHistoryId = await fetchCurrentHistoryId(userId, linkedInbox?.client);
    if (currentHistoryId) await storeHistoryId(userId, currentHistoryId, linkedInbox);
  }

  return { synced: rawEmails.length, newCount, source: "gmail" };
}

/**
 * Sync Gmail → DB, history-aware and per-account (primary or linked inbox).
 *
 * The old single-page top-30 `messages.list` PERMANENTLY missed any message
 * beyond the newest 30 when >30 arrived between syncs (Pub/Sub drop or a slept
 * process): reconcile only deletes/refreshes KNOWN rows, so unseen ids were
 * never gap-filled. This routes through the Gmail History API from a stored
 * watermark so every INBOX addition is fetched. Only inserts new emails / updates
 * existing ones. Returns count of new + total processed emails.
 *
 * CRITICAL ordering: persist FIRST, advance the watermark ONLY after the
 * fetch+persist completes without a thrown error — persistGmailEmail is
 * idempotent, so re-processing on the next sync is safe if we didn't advance.
 */
export async function syncEmails(
  userId: string,
  maxResults = 30,
  query?: string,
  // Multi-account: when set, sync a LINKED secondary inbox using its own OAuth
  // client, and stamp every persisted email with its account id. Omitted =
  // primary Google account (unchanged behavior).
  linkedInbox?: LinkedInbox,
): Promise<{ synced: number; newCount: number; source: "gmail" }> {
  const result = await syncEmailsOnce(userId, maxResults, query, linkedInbox);
  // The primary inbox's "last synced" for Account Health: a completed INBOX sync
  // (every return above is one; failures throw). Linked inboxes stamp their own
  // row in syncLinkedInboxesForUser; an ad-hoc search is not a sync.
  if (!linkedInbox && !query) await stampPrimarySynced(userId);
  return result;
}

/** Best-effort: a sync that worked must not fail on its status stamp. */
async function stampPrimarySynced(userId: string): Promise<void> {
  try {
    await prisma.userToken.updateMany({
      where: { userId, provider: "google" },
      data: { lastSyncedAt: new Date() },
    });
  } catch (err) {
    logDbFailure("[EMAIL] could not stamp lastSyncedAt", err, { ids: { userId } });
  }
}

async function syncEmailsOnce(
  userId: string,
  maxResults: number,
  query: string | undefined,
  linkedInbox: LinkedInbox | undefined,
): Promise<{ synced: number; newCount: number; source: "gmail" }> {
  // For a linked inbox, "self" (self-reply detection in the firewall) is that
  // inbox's own address, not the primary user's email.
  const userEmail = linkedInbox?.email ?? (await resolveUserEmail(userId));

  // A search query is an ad-hoc filtered fetch, not INBOX incremental sync —
  // keep it on the direct snapshot path with no watermark side effects.
  const storedHistoryId = query ? null : await readStoredHistoryId(userId, linkedInbox);

  // First sync (no watermark): snapshot to populate + baseline for next time.
  if (!storedHistoryId) {
    return syncSnapshot(userId, maxResults, query, userEmail, linkedInbox);
  }

  // Incremental: gap-fill every INBOX addition since the stored watermark.
  const history = await fetchGmailHistory(userId, storedHistoryId, linkedInbox?.client);
  if (!history) {
    // Linked client's history fetch returned null = token rejected → flag it so
    // the fan-out prompts a reconnect (merged from the multi-inbox reconnect path).
    if (linkedInbox) await markLinkedInboxForReconnect(userId, linkedInbox.id);
    throw new Error("Gmail not connected"); // auth failure
  }

  // Watermark aged out of Gmail's ~7-day retention → snapshot + re-baseline.
  // Reaching here means more than a week of mail is missing, so go deeper than
  // the caller's per-tick depth. Math.max, never a replacement: a caller that
  // explicitly asked for more must not be narrowed to the catch-up cap.
  if (history.expired) {
    return syncSnapshot(
      userId,
      Math.max(maxResults, EXPIRED_WATERMARK_CATCHUP_MAX),
      query,
      userEmail,
      linkedInbox,
    );
  }

  const newCount = await persistEmailBatch(
    userId,
    history.emails,
    userEmail,
    linkedInbox?.id ?? null,
  );
  await applyLabelChanges(userId, linkedInbox?.id ?? null, history.labelEvents);

  // Advance the watermark ONLY after a clean persist, and only to a real id.
  if (history.newHistoryId) await storeHistoryId(userId, history.newHistoryId, linkedInbox);

  return { synced: history.emails.length, newCount, source: "gmail" };
}

/**
 * Read/star/label changes made in Gmail since the watermark. Never blocks the
 * sync: new mail is already stored. A change whose write failed here is picked
 * up by reconcile's re-check only if the message is among the newest
 * RECONCILE_REFRESH_CAP rows; an older one waits for its next change.
 */
async function applyLabelChanges(
  userId: string,
  linkedInboxAccountId: string | null,
  events: readonly GmailLabelEvent[],
): Promise<void> {
  try {
    await applyHistoryLabelEvents(userId, linkedInboxAccountId, events);
  } catch (err) {
    logDbFailure("[EMAIL-SYNC] history label changes skipped", err, {
      ids: { userId, linkedInboxAccountId },
    });
    captureDbFailure("[EMAIL-SYNC] history label changes skipped", err, {
      tags: { scope: "email.sync.history.labels", userId },
      extra: { linkedInboxAccountId },
    });
  }
}

/**
 * Spam-lane sweep (SPAM_INTAKE_ENABLED, default OFF): read the N most recent
 * SPAM-labeled messages so a real mail Gmail wrongly spammed still reaches
 * the queue. Rides the snapshot/query path deliberately — a query fetch skips
 * the INBOX watermark (syncSnapshot), so the spam lane can never corrupt the
 * incremental history sync. Persisted rows carry the SPAM label; the judge's
 * spam floor keeps them out of PUSH/MEETING and autoEligible stays false.
 * Best-effort: returns 0 on any failure (the next tick retries).
 */
export async function syncSpamLane(userId: string): Promise<number> {
  if (!spamIntakeEnabled()) return 0;
  try {
    // The snapshot path, as syncEmails(userId, cap, "in:spam") ran it (a query
    // fetch never touches the INBOX watermark), with one filter before persist.
    const raw = await fetchGmailEmails(userId, SPAM_FETCH_CAP, "in:spam");
    if (!raw) throw new Error("Gmail not connected");
    const kept = await withoutSuppressed(userId, raw);
    return await persistEmailBatch(userId, kept, await resolveUserEmail(userId), null);
  } catch (err) {
    if (isBackgroundStopped(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (!/not connected/i.test(msg)) {
      logDbFailure("[MAIL-SYNC] spam lane failed", err, { ids: { userId } });
    }
    return 0;
  }
}

/**
 * The spam-lane messages a live mail action took out of the inbox in the last
 * 30 days are not read back in (docs/design/mail-cleanup-actions.md, design §5):
 * a mail the user archived, trashed or reported as spam stays gone, where before
 * the next sweep re-ingested an archived spam row. An undone action no longer
 * suppresses. Fail-open: a failed ledger read keeps the sweep as it was.
 */
async function withoutSuppressed(userId: string, raw: GmailRawEmail[]): Promise<GmailRawEmail[]> {
  if (raw.length === 0) return raw;
  const unblocked = await withoutBlockedSenders(userId, raw);
  try {
    const suppressed = await suppressedProviderIds(
      userId,
      unblocked.map((email) => email.gmailId),
    );
    return suppressed.size === 0
      ? unblocked
      : unblocked.filter((email) => !suppressed.has(email.gmailId));
  } catch (err) {
    logDbFailure("[MAIL-SYNC] spam-lane suppression read failed", err, { ids: { userId } });
    return unblocked;
  }
}

/**
 * Spam from a sender the user blocked is not read into the spam lane (PR4): it
 * is where the block would put it anyway. Primary Gmail only, like the sweep.
 * A no-op while SENDER_BLOCK_ENABLED is off for the user; fail-open.
 */
async function withoutBlockedSenders(
  userId: string,
  raw: GmailRawEmail[],
): Promise<GmailRawEmail[]> {
  const isBlocked = await blockedSenderMatcher(userId, null);
  return isBlocked ? raw.filter((email) => !isBlocked(email.from)) : raw;
}

// ─── Gmail ↔ DB Reconciliation ────────────────────────────────────────────

/**
 * On-demand fan-out: sync the user's LINKED Google inboxes, behind
 * MULTI_INBOX_SYNC_ENABLED and scoped by billing/mail-sync-scope.ts (the same
 * rule as connecting them: paywall off or multi_account → all; otherwise only
 * the first mailbox, when it is a linked row). This exists so the manual
 * "Force Sync" / open-Mail path syncs linked inboxes too — before, linked mail
 * ONLY synced on a scheduler tick (which needs automation enabled), so a user
 * who opened Mail saw their primary account refresh but the linked inbox
 * stayed "Not yet synced". The scheduler also calls it for users without a
 * primary Google token. Per-account isolation + stamps lastSyncedAt so the UI
 * reflects it. Returns total new count.
 */
export async function syncLinkedInboxesForUser(userId: string): Promise<{ newCount: number }> {
  if (!MULTI_INBOX_SYNC_ENABLED) return { newCount: 0 };
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true, email: true },
  });
  if (!user) return { newCount: 0 };
  const [allLinked, primaryToken] = await Promise.all([
    getLinkedInboxClients(userId),
    prisma.userToken.findFirst({ where: { userId, provider: "google" }, select: { id: true } }),
  ]);
  // A Klorn Teams seat counts (org/effective-tier.ts).
  const plan = await effectivePlan({ id: userId, plan: user.plan });
  const linked = await scopeLinkedInboxes(userId, plan, user.role, allLinked);
  // A linked row mirroring the primary address (pre-guard data) would sync
  // the same mailbox twice per pass — skip it; the primary sync covers it.
  // Only when a primary Gmail exists: without one, a linked inbox at the login
  // address IS the user's mailbox and must sync.
  const primaryEmail = primaryToken ? (user.email ?? "").trim().toLowerCase() : null;
  let newCount = 0;
  for (const inbox of linked) {
    endIfStopping();
    if (primaryEmail !== null && inbox.email.trim().toLowerCase() === primaryEmail) continue;
    try {
      const r = await syncEmails(userId, 20, undefined, {
        id: inbox.id,
        email: inbox.email,
        client: inbox.client,
      });
      newCount += r.newCount;
      // Floor of 5 (not gated on newCount): linked mail ingested by an earlier
      // pass that never got summarized must not stay "not analyzed" forever.
      // The query only returns unsummarized rows, so a clean backlog costs 0 calls.
      await summarizeUnsummarizedEmails(userId, Math.max(r.newCount, 5));
      await prisma.linkedInboxAccount.updateMany({
        where: { id: inbox.id, userId },
        data: { lastSyncedAt: new Date() },
      });
    } catch (err) {
      // Isolate per-account failures — one revoked/erroring linked inbox must not
      // sink the others or the request. Never silent (captureError is a no-op
      // without a Sentry DSN).
      logDbFailure("[EMAIL-SYNC] on-demand linked sync failed", err, {
        ids: { userId, linkedInboxAccountId: inbox.id },
      });
      captureDbFailure("[EMAIL-SYNC] on-demand linked sync failed", err, {
        tags: { scope: "email.sync.linked-ondemand", userId },
        extra: { linkedInboxAccountId: inbox.id },
      });
    }
  }
  return { newCount };
}

/**
 * Reconcile local DB with Gmail for the PRIMARY account.
 * Removes DB emails that no longer exist in Gmail INBOX (deleted/archived/trashed)
 * and refreshes read/star status. Scoped to primary rows only — linked secondary
 * inboxes are reconciled separately by reconcileLinkedInboxes.
 */
export async function reconcileEmails(
  userId: string,
): Promise<{ removed: number; updated: number }> {
  const auth = await getAuthedClient(userId);
  if (!auth) throw new Error("Gmail not connected");
  const gmail = google.gmail({ version: "v1", auth });
  return reconcileInboxScope(userId, gmail, null);
}

/**
 * Reconcile every LINKED secondary inbox, each against its OWN Gmail client and
 * scoped to its own rows. Without this, once MULTI_INBOX_SYNC_ENABLED is on,
 * linked-inbox mail removed in Gmail would accumulate forever in the mirror
 * (reconcileEmails only touches primary rows) and read/star drift on linked rows
 * would never self-heal. Per-account isolation: one revoked/erroring linked inbox
 * never aborts the others. Callers gate this on MULTI_INBOX_SYNC_ENABLED, mirroring
 * the sync fan-out.
 */
export async function reconcileLinkedInboxes(
  userId: string,
): Promise<{ removed: number; updated: number }> {
  const linked = await getLinkedInboxClients(userId);
  let removed = 0;
  let updated = 0;
  for (const account of linked) {
    endIfStopping();
    try {
      const gmail = google.gmail({ version: "v1", auth: account.client });
      const r = await reconcileInboxScope(userId, gmail, account.id);
      removed += r.removed;
      updated += r.updated;
    } catch (err) {
      // Isolate per-account failures (e.g. a revoked linked token) so one bad
      // inbox never strands the rest — and never silently: console first
      // (captureError is a no-op without a Sentry DSN).
      logDbFailure("[EMAIL-SYNC] linked-inbox reconcile failed", err, {
        ids: { userId, linkedInboxAccountId: account.id },
      });
      captureDbFailure("[EMAIL-SYNC] linked-inbox reconcile failed", err, {
        tags: { scope: "email.reconcile.linked", userId },
        extra: { linkedInboxAccountId: account.id },
      });
    }
  }
  return { removed, updated };
}

/**
 * The stored rows no longer in the INBOX listing, for the large-INBOX path: the
 * listing goes over as one array, so its size is not bound by the parameter
 * limit, and only the rows that left come back. Same spam-lane exclusion as the
 * NOT IN query: spam rows are never listed.
 */
const leftLargeInbox = (
  userId: string,
  linkedInboxAccountId: string | null,
  inboxIds: string[],
  listedFrom: Date,
): Promise<RemovedMail[]> =>
  prisma.$queryRaw<RemovedMail[]>(Prisma.sql`
    SELECT e."id", e."gmailId", e."receivedAt"
    FROM "EmailMessage" e
    LEFT JOIN unnest(${inboxIds}::text[]) AS listed("id") ON listed."id" = e."gmailId"
    WHERE e."userId" = ${userId}
      AND e."linkedInboxAccountId" IS NOT DISTINCT FROM ${linkedInboxAccountId}::text
      AND e."syncedAt" < (${listedFrom}::timestamptz AT TIME ZONE 'UTC')
      AND listed."id" IS NULL
      AND NOT ('SPAM' = ANY(COALESCE(e."labels", '{}')))`);

/**
 * Core reconcile for ONE inbox scope: the primary account (linkedInboxAccountId =
 * null) or a single linked secondary inbox. `gmail` is THAT account's client;
 * every DB query is scoped to `{ userId, linkedInboxAccountId }`, so a reconcile
 * driven by one account's INBOX can never touch another account's rows.
 */
async function reconcileInboxScope(
  userId: string,
  gmail: gmail_v1.Gmail,
  linkedInboxAccountId: string | null,
): Promise<{ removed: number; updated: number }> {
  // Rows synced after this instant are never stale, whatever the listing says.
  // The listing pages newest-first and can run for minutes, and reconcile runs
  // detached from the scheduler's per-user cycle (reconcile-job.ts), so a sync
  // (the next tick's, or Gmail push) can store mail that arrived after page 1
  // was read. Such mail is missing from the listing, and once the history
  // watermark has moved past it nothing would fetch it again.
  const listedFrom = new Date();
  // Get ALL current INBOX message IDs from Gmail (lightweight list call)
  const inboxIds = new Set<string>();
  let pageToken: string | undefined;
  try {
    do {
      endIfStopping();
      const res = await gmail.users.messages.list({
        userId: "me",
        labelIds: ["INBOX"],
        maxResults: 500,
        pageToken,
      });
      for (const msg of res.data.messages || []) {
        if (msg.id) inboxIds.add(msg.id);
      }
      pageToken = res.data.nextPageToken || undefined;
    } while (pageToken);
  } catch (err) {
    if (isGoogleAuthError(err)) {
      // Flag the RIGHT account for reconnect — the linked row on a linked-scope
      // failure, the primary token otherwise. A linked failure must never poison
      // the primary connection (markGoogleTokenForReconnect is userId-keyed).
      if (linkedInboxAccountId) await markLinkedInboxForReconnect(userId, linkedInboxAccountId);
      else await markGoogleTokenForReconnect(userId);
      throw new Error("Gmail not connected");
    }
    throw err;
  }

  // An empty INBOX listing is almost always a transient Gmail hiccup, not the
  // user archiving every message. Treating it as "all stale" would wipe the
  // entire local mirror, so skip this tick rather than mass-delete. (Trade-off:
  // a genuinely-empty INBOX keeps its now-stale rows until one message returns.)
  if (inboxIds.size === 0) {
    return { removed: 0, updated: 0 };
  }
  const inboxIdList = Array.from(inboxIds);

  // Remove DB rows no longer in INBOX. For a normal-sized INBOX, let Postgres do
  // the diff with NOT IN — no need to load the whole mailbox into Node. For a
  // pathologically large INBOX a single NOT IN would exceed the 65535 bind-param
  // ceiling, so the listing goes over as one array and the (usually tiny) stale
  // set is deleted by id, in chunks. No query exceeds INBOX_PARAM_CAP.
  // CRITICAL: scope every query to THIS account's rows. inboxIdList was built
  // from this account's INBOX, so rows tagged to a DIFFERENT account would all
  // match `gmailId notIn inboxIdList` and be wrongly wiped without this guard.
  const scope = { userId, linkedInboxAccountId } as const;
  const syncedBeforeListing = { syncedAt: { lt: listedFrom } };
  let removed = 0;
  let leftInbox: RemovedMail[] = [];
  if (inboxIdList.length <= INBOX_PARAM_CAP) {
    // Resolve the attention items of the rows we're about to delete BEFORE the
    // delete, so an archived/trashed email leaves the attention queue instead of
    // orphaning an OPEN item the priority amplifier keeps surfacing forever.
    // Spam-lane rows are NOT in the INBOX listing by definition — without the
    // label exclusion every synced spam row would be wiped on the next
    // reconcile tick. Their lifecycle is aging, not reconcile (v1 tradeoff:
    // a spam the user deletes in Gmail lingers until it ages out).
    const staleWhere = {
      ...scope,
      gmailId: { notIn: inboxIdList },
      NOT: { labels: { has: "SPAM" } },
      ...syncedBeforeListing,
    };
    const stale = await prisma.emailMessage.findMany({
      where: staleWhere,
      select: { id: true, gmailId: true, receivedAt: true },
    });
    leftInbox = stale;
    await resolveAttentionForEmails(
      userId,
      stale.map((r) => r.id),
    );
    const res = await prisma.emailMessage.deleteMany({ where: staleWhere });
    removed = res.count;
  } else {
    leftInbox = await leftLargeInbox(userId, linkedInboxAccountId, inboxIdList, listedFrom);
    const staleIds = leftInbox.map((e) => e.id);
    await resolveAttentionForEmails(userId, staleIds);
    for (let i = 0; i < staleIds.length; i += INBOX_PARAM_CAP) {
      const res = await prisma.emailMessage.deleteMany({
        // ...scope (not just userId): staleIds already come from scope-filtered
        // rows so this can't cross accounts today, but carrying the account
        // boundary on the delete itself keeps the "every reconcile query is
        // account-scoped" invariant true on every path.
        where: { ...scope, id: { in: staleIds.slice(i, i + INBOX_PARAM_CAP) } },
      });
      removed += res.count;
    }
  }
  if (removed > 0) {
    const label = linkedInboxAccountId ? `linked ${linkedInboxAccountId}` : "primary";
    console.log(
      `[EMAIL-SYNC] Reconciled: removed ${removed} stale emails for user ${userId} (${label})`,
    );
  }
  // Mail that left the INBOX outside Klorn (Klorn's own archive/trash already
  // deleted its row): the user cleared it in Gmail. Never throws.
  if (leftInbox.length > 0) await noteProviderArchives(userId, gmail, leftInbox);

  // Refresh read/star status for the most recent N rows (bounded). After the
  // delete above, every remaining row in THIS scope is in INBOX, so the
  // most-recent N are exactly the rows worth re-checking — no INBOX-sized IN
  // clause needed, and the per-row Gmail get + updateMany cost stays capped at N.
  // Re-checked against THIS account's client, so a foreign gmailId would 404 there.
  const remaining = await prisma.emailMessage.findMany({
    where: scope,
    select: { gmailId: true, isRead: true, isStarred: true, labels: true },
    orderBy: { receivedAt: "desc" },
    take: RECONCILE_REFRESH_CAP,
  });
  const updated = await refreshReadStatus(gmail, userId, remaining);

  return { removed, updated };
}

type StoredReadStatus = { gmailId: string; isRead: boolean; isStarred: boolean; labels: string[] };

function sameReadStatus(
  stored: StoredReadStatus,
  next: Omit<StoredReadStatus, "gmailId">,
): boolean {
  return (
    stored.isRead === next.isRead &&
    stored.isStarred === next.isStarred &&
    stored.labels.length === next.labels.length &&
    stored.labels.every((label, i) => label === next.labels[i])
  );
}

/**
 * Refresh read/star/labels for each stored row via a minimal messages.get,
 * with bounded concurrency. Returns the count of rows refreshed (checked against
 * Gmail and current in the DB). A row whose state did not move is not written:
 * the refresh runs every 30 minutes over the RECONCILE_REFRESH_CAP most recent
 * rows, and writing each one back was ~77k UPDATEs a day of outbound SQL when
 * the cap was 500. A message deleted
 * between the list and the get is skipped silently — that is an expected race,
 * not a failure.
 */
async function refreshReadStatus(
  gmail: gmail_v1.Gmail,
  userId: string,
  rows: StoredReadStatus[],
): Promise<number> {
  const sem = new Semaphore(RECONCILE_CONCURRENCY);
  const results = await sem.all<number>(
    rows.map((row) => async () => {
      const { gmailId } = row;
      endIfStopping();
      try {
        const detail = await gmail.users.messages.get({
          userId: "me",
          id: gmailId,
          format: "minimal",
        });
        const labelIds = detail.data.labelIds || [];
        const next = {
          isRead: !labelIds.includes("UNREAD"),
          isStarred: labelIds.includes("STARRED"),
          labels: labelIds,
        };
        if (sameReadStatus(row, next)) return 1;
        const result = await prisma.emailMessage.updateMany({
          where: { userId, gmailId },
          data: next,
        });
        return result.count > 0 ? 1 : 0;
      } catch (err) {
        // Deleted between list and get — expected race, skip silently.
        if (isGoogleNotFoundError(err)) return 0;
        endIfBrokenOff();
        // Anything else (transient 429/5xx under parallelism, a DB hiccup): skip
        // this one message so a single failure doesn't sink the whole reconcile,
        // but leave a signal — a bare swallow here would hide a quota or
        // connectivity problem behind an under-counted `updated`.
        logDbFailure("[EMAIL-SYNC] refreshReadStatus skipped", err, { ids: { userId, gmailId } });
        captureDbFailure("[EMAIL-SYNC] refreshReadStatus skipped", err, {
          tags: { scope: "email.sync.reconcile.readstatus" },
          extra: { userId, gmailId },
        });
        return 0;
      }
    }),
  );
  return results.reduce((sum, n) => sum + n, 0);
}
