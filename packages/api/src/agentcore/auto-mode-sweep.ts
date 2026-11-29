/**
 * Auto-MODE reply sweep (ontology v2, guideline-driven unattended replies).
 *
 * Extracted from automation-scheduler's runUserCycle so the ORDERING
 * contracts the security review pinned (2026-08-16) are testable:
 *   1. dedupe lookup runs BEFORE any LLM spend,
 *   2. the recipient is validated BEFORE the LLM and the ledger,
 *   3. the ledger is written BEFORE the send (unique dedupeKey =
 *      at-most-once lock; a P2002 loser must never send),
 *   4. a send failure REWRITES the ledger to a failure record (never a
 *      false "Klorn replied for you") and leaves the item OPEN,
 *   5. empty drafts retry at most AUTO_MODE_MAX_DRAFT_ATTEMPTS times.
 *
 * Every side effect goes through `deps` so the tests inject fakes and assert
 * call order; automation-scheduler wires the real implementations. The
 * flag/mode/entitlement gate stays at the call site — this module assumes the
 * caller already decided the sweep should run.
 */

import { captureLlmFailure } from "../llm/report-llm-failure.js";
import { parseAddress } from "../mail/email-address.js";
import type { SentEvidence } from "./auto-mode-sent-evidence.js";

/// Sweep bounds: only items judged within the lookback are candidates (older
/// mail deserves a human, not a late robot reply), and each tick spends at
/// most AUTO_MODE_MAX_PER_TICK model drafts so a burst can't drain the LLM
/// budget. The cap counts DRAFTS, not candidates: a candidate skipped before
/// the model (dedupe, blocked, no sent history) costs a DB read, and must not
/// take a slot, or five recent strangers would starve every sender the user
/// actually writes to for the whole lookback.
export const AUTO_MODE_LOOKBACK_MS = 6 * 60 * 60 * 1000;
export const AUTO_MODE_MAX_PER_TICK = 5;
/// Candidates read per tick (the candidate source's own scan cap,
/// auto-mode-candidates.ts AUTO_MODE_CANDIDATE_SCAN_MAX).
export const AUTO_MODE_CANDIDATES_PER_TICK = 50;
/// A candidate whose draft keeps coming back empty is retried at most this
/// many times. In-memory by design — a restart resetting the count is harmless.
export const AUTO_MODE_MAX_DRAFT_ATTEMPTS = 3;
/// The grant for an unattended reply (#678, epic #1844): the user has written
/// to the recipient at least this many times themselves. Two, not one: a
/// single send can be a one-off (a cold reply, an unsubscribe-by-hand); two is
/// a correspondence. Raising it narrows auto-mode; lowering it below 1 would
/// let a stranger get a reply on model scores alone.
export const AUTO_MODE_MIN_SENT_EVIDENCE = 2;
/// ...of which at least this many a human provably wrote (Klorn saw it, or it
/// started its own Gmail thread). An automatic responder outside Klorn only
/// ever replies, so mail that triggers it twice never earns this
/// (auto-mode-sent-evidence.ts).
export const AUTO_MODE_MIN_AUTHORED_SENDS = 1;

const autoModeDraftAttempts = new Map<string, number>();
/// Printable ASCII, no spaces: the only recipient strings an unattended reply
/// is sent to (the floor's single-recipient check runs on top of this).
const PLAIN_ASCII_ADDRESS = /^[\x21-\x7e]+$/;
/// Items whose sender the user has not written to enough, until when (epoch
/// ms). Kept for the lookback window: such an item stays OPEN and eligible, and
/// re-querying its sent history every tick would repeat the same answer. An
/// item the user wants answered after writing to the sender is a human reply
/// anyway. In-memory by design: a restart only costs one lookup per item.
const noGrantUntil = new Map<string, number>();

/** The sent-history lookup, with a failure treated as unknown (fail closed). */
async function sentEvidenceOrNull(
  deps: AutoModeSweepDeps,
  userId: string,
  toAddr: string,
  itemId: string,
): Promise<SentEvidence | null> {
  try {
    const evidence = await deps.sentEvidence(userId, toAddr);
    const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
    return evidence && finite(evidence.sends) && finite(evidence.authored) ? evidence : null;
  } catch (err) {
    // Facts only: the skip line names the item, not the address. Reported too,
    // so a lookup that keeps failing (auto-mode quietly answering nobody) is
    // visible; reportError is the facts-only reporter.
    deps.warn(`[AUTOMATION] auto-mode sent-history lookup failed: ${itemId}`);
    deps.reportError(err, itemId);
    return null;
  }
}

/** Why the sent history does not grant an unattended reply, or null when it does. */
function grantRefusal(evidence: SentEvidence | null): string | null {
  if (evidence === null) return "sent-history-unavailable";
  if (evidence.sends < AUTO_MODE_MIN_SENT_EVIDENCE) return "no-sent-history";
  if (evidence.authored < AUTO_MODE_MIN_AUTHORED_SENDS) return "no-authored-send";
  return null;
}

/** Test hook: reset the in-memory attempt counter between cases. */
export function resetAutoModeDraftAttempts(): void {
  autoModeDraftAttempts.clear();
  noGrantUntil.clear();
}

function pruneNoGrant(now: number): void {
  for (const [itemId, until] of noGrantUntil) {
    if (until <= now) noGrantUntil.delete(itemId);
  }
}

export interface AutoModeCandidate {
  id: string;
  sourceId: string;
}

export interface AutoModeEmail {
  id: string;
  gmailId: string;
  from: string;
  subject: string;
  body: string | null;
  listUnsubscribeUrl?: string | null;
  listUnsubscribeMailto?: string | null;
  /** EmailMessage.dmarcPass. Required so a select that forgets it fails to compile. */
  dmarcPass: boolean | null;
}

export interface AutoModeSweepDeps {
  findCandidates: (userId: string, since: Date, take: number) => Promise<AutoModeCandidate[]>;
  findEmail: (userId: string, emailRowId: string) => Promise<AutoModeEmail | null>;
  /** True when an auto-reply or auto-mode ledger already claims this gmailId. */
  alreadyReplied: (userId: string, gmailId: string) => Promise<boolean>;
  isSingleRecipient: (to: string) => boolean;
  /** The shared unattended-reply guards (machine/list mail, own address, daily cap). */
  replyBlocked: (userId: string, email: AutoModeEmail) => Promise<string | null>;
  /**
   * The grant: how many times the user wrote to the reply's recipient
   * (auto-mode-sent-evidence.ts). null = unknown. Throwing = unknown. Either
   * way nothing is sent.
   */
  sentEvidence: (userId: string, toAddr: string) => Promise<SentEvidence | null>;
  draftReply: (
    email: { from: string; subject: string; body: string },
    userId: string,
    guideline: string,
  ) => Promise<string | null>;
  /** Post-LLM race guard: does the email row still exist? */
  emailStillExists: (emailRowId: string) => Promise<boolean>;
  /** Winner-only ledger create; null = a concurrent tick already claimed it. */
  writeLedger: (userId: string, gmailId: string, toAddr: string) => Promise<{ id: string } | null>;
  send: (
    userId: string,
    toAddr: string,
    subject: string,
    body: string,
    inReplyToEmailId: string,
  ) => Promise<void>;
  /**
   * Send failed after the ledger committed — rewrite it as a failure record.
   * `sendErr` lets the record say whether delivery is unknown or certainly not
   * happened.
   */
  markLedgerFailed: (
    ledgerId: string,
    toAddr: string,
    gmailId: string,
    sendErr: unknown,
  ) => Promise<void>;
  resolveItem: (itemId: string) => Promise<void>;
  warn: (message: string) => void;
  reportError: (err: unknown, itemId: string) => void;
  now: () => number;
}

/**
 * The sweep's production `reportError`: facts only (class, status, provider
 * code, the throw site's frames). The failure is usually the guideline reply's
 * model call, whose error can quote the mail. A send or ledger failure keeps
 * its class, status and frames but loses its message too.
 */
export function autoModeReplyFailureReporter(userId: string): AutoModeSweepDeps["reportError"] {
  return (err, itemId) =>
    captureLlmFailure("[AUTOMATION] auto-mode reply failed", err, {
      tags: { scope: "automation.auto-mode-reply" },
      extra: { userId, itemId },
    });
}

/** Extract the reply-to address from a From header. Pure for the tests. */
export function recipientFromHeader(from: string): string {
  return parseAddress(from);
}

export async function runAutoModeSweep(
  userId: string,
  guideline: string,
  deps: AutoModeSweepDeps,
): Promise<void> {
  const since = new Date(deps.now() - AUTO_MODE_LOOKBACK_MS);
  pruneNoGrant(deps.now());
  const candidates = await deps.findCandidates(userId, since, AUTO_MODE_CANDIDATES_PER_TICK);
  let drafts = 0;
  for (const item of candidates) {
    if (drafts >= AUTO_MODE_MAX_PER_TICK) break;
    // Known no-grant: skip silently (logged once, when it was decided).
    if ((noGrantUntil.get(item.id) ?? 0) > deps.now()) continue;
    try {
      const email = await deps.findEmail(userId, item.sourceId);
      if (!email) continue;
      // Never double-answer one mail: an EmailRule reply or an earlier mode
      // reply already claimed it. MUST precede any LLM spend.
      if (await deps.alreadyReplied(userId, email.gmailId)) continue;
      // Refuse a malformed/crafted From BEFORE any LLM spend or ledger
      // write — the floor's single-recipient guard would only reject it
      // after the ledger already claimed "replied".
      const toAddr = recipientFromHeader(email.from);
      if (!deps.isSingleRecipient(toAddr)) {
        deps.warn(`[AUTOMATION] auto-mode skip: non-single recipient from ${item.id}`);
        continue;
      }
      // Machine/list mail, the user's own address, the daily cap: before any LLM spend.
      const blocked = await deps.replyBlocked(userId, email);
      if (blocked) {
        deps.warn(`[AUTOMATION] auto-mode skip (${blocked}): ${item.id}`);
        continue;
      }
      // The receiving server must have authenticated the sender (DMARC pass
      // for the From domain). Otherwise a spoofed known contact on a domain
      // without DMARC enforcement gets an LLM draft sent from the user's
      // address to the real contact. Unknown (null) is a refusal too.
      if (email.dmarcPass !== true) {
        deps.warn(`[AUTOMATION] auto-mode skip (sender-not-authenticated): ${item.id}`);
        // Fixed per row (written once at ingest): do not re-read it every tick.
        noGrantUntil.set(item.id, deps.now() + AUTO_MODE_LOOKBACK_MS);
        continue;
      }
      // The history key and the send address must be the same string: a
      // non-ASCII address can case-fold onto a real contact's (U+212A "K" →
      // "k") while the send goes to the raw string. Unattended replies only
      // ever go to plain ASCII mailboxes; anything else is a human reply.
      if (!PLAIN_ASCII_ADDRESS.test(toAddr)) {
        deps.warn(`[AUTOMATION] auto-mode skip (non-ascii-recipient): ${item.id}`);
        continue;
      }
      // The grant (#678): only someone the user has written to themselves may
      // get an unattended reply. The judge's autoEligible flag is model-scored
      // and can only narrow this set, never widen it. Before any LLM spend.
      const evidence = await sentEvidenceOrNull(deps, userId, toAddr, item.id);
      const why = grantRefusal(evidence);
      if (why !== null) {
        deps.warn(`[AUTOMATION] auto-mode skip (${why}): ${item.id}`);
        // Remember a definite "no"; an unavailable lookup is retried next tick.
        if (evidence !== null) noGrantUntil.set(item.id, deps.now() + AUTO_MODE_LOOKBACK_MS);
        // (`why` is a fixed code, never the address.)
        continue;
      }
      const attempts = autoModeDraftAttempts.get(item.id) ?? 0;
      if (attempts >= AUTO_MODE_MAX_DRAFT_ATTEMPTS) continue;
      drafts += 1;
      const draft = await deps.draftReply(
        { from: email.from, subject: email.subject, body: email.body || "" },
        userId,
        guideline,
      );
      if (!draft) {
        autoModeDraftAttempts.set(item.id, attempts + 1);
        continue;
      }
      autoModeDraftAttempts.delete(item.id);
      // Race guard mirroring the rule sweep: the LLM took seconds — skip if
      // the source row vanished (delete/reconcile).
      if (!(await deps.emailStillExists(email.id))) continue;
      // Ledger BEFORE send — deliberately. The unique dedupeKey is the
      // cross-tick concurrency lock: an unattended DOUBLE-send is worse
      // than a missed one.
      const ledger = await deps.writeLedger(userId, email.gmailId, toAddr);
      if (!ledger) continue;
      try {
        await deps.send(userId, toAddr, `Re: ${email.subject}`, draft, email.id);
      } catch (sendErr) {
        // The ledger must not lie: rewrite it as a failure record so the
        // user is never told a reply went out when it didn't. No retry
        // (at-most-once holds); the item stays OPEN for the human lane.
        await deps.markLedgerFailed(ledger.id, toAddr, email.gmailId, sendErr);
        throw sendErr;
      }
      // Klorn handled it — resolve the item so the queue stays clean.
      await deps.resolveItem(item.id);
    } catch (err) {
      deps.warn(`[AUTOMATION] auto-mode reply failed for item ${item.id} (user ${userId})`);
      deps.reportError(err, item.id);
    }
  }
}
