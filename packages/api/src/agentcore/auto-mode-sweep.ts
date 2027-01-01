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

import { endIfBrokenOff, endIfStopping, finishAlways } from "../handover/stop-signal.js";
import { captureLlmFailure } from "../llm/report-llm-failure.js";
import { parseAddress } from "../mail/email-address.js";
import type { UnattendedDraft } from "../mail/unattended-reply-check.js";
import { AutoReplyThreadSlotError, FollowUpNotSavedError } from "./auto-reply-refusals.js";
import type { Consent, ConsentQuery } from "./unattended-consent.js";

/// Sweep bounds: only items judged within the lookback are candidates (older
/// mail deserves a human, not a late robot reply), and each tick spends at
/// most AUTO_MODE_MAX_PER_TICK model drafts so a burst can't drain the LLM
/// budget. The cap counts DRAFTS, not candidates: a candidate skipped before
/// the model (dedupe, blocked, no consent) costs a DB read, and must not take
/// a slot, or five recent strangers would starve every contact the user
/// approved for the whole lookback.
export const AUTO_MODE_LOOKBACK_MS = 6 * 60 * 60 * 1000;
export const AUTO_MODE_MAX_PER_TICK = 5;
/// Candidates read per tick (the candidate source's own scan cap,
/// auto-mode-candidates.ts AUTO_MODE_CANDIDATE_SCAN_MAX).
export const AUTO_MODE_CANDIDATES_PER_TICK = 50;
/// A candidate whose draft keeps coming back empty is retried at most this
/// many times. In-memory by design — a restart resetting the count is harmless.
export const AUTO_MODE_MAX_DRAFT_ATTEMPTS = 3;

const autoModeDraftAttempts = new Map<string, number>();
/// Printable ASCII, no spaces: the only recipient strings an unattended reply
/// is sent to (the floor's single-recipient check runs on top of this).
const PLAIN_ASCII_ADDRESS = /^[\x21-\x7e]+$/;
/// Items refused for a reason fixed for the lookback (no consent for that
/// sender, sender not authenticated), until when (epoch ms). Such an item stays
/// OPEN and eligible, and re-asking every tick would repeat the same answer;
/// approving the contact later is for new mail. In-memory by design: a restart
/// only costs one lookup per item.
const skipUntil = new Map<string, number>();

/** A consent answer the sweep can rely on, or null. */
function wellFormedConsent(value: unknown): Consent | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as Record<string, unknown>;
  if (c.kind === "grant" && typeof c.grantId === "string" && c.grantId) {
    return { kind: "grant", grantId: c.grantId };
  }
  if (c.kind === "rule" && typeof c.ruleId === "string" && c.ruleId) {
    return { kind: "rule", ruleId: c.ruleId };
  }
  return null;
}

type ConsentLookup = { ok: true; consent: Consent | null } | { ok: false };

/** The consent lookup; a failure is "unknown" (no send, not remembered), reported. */
async function lookupConsent(
  deps: AutoModeSweepDeps,
  userId: string,
  query: ConsentQuery,
  itemId: string,
): Promise<ConsentLookup> {
  try {
    return { ok: true, consent: wellFormedConsent(await deps.consent(userId, query)) };
  } catch (err) {
    // Facts only: the skip line names the item, not the address. Reported too,
    // so a lookup that keeps failing (auto-mode quietly answering nobody) is
    // visible; reportError is the facts-only reporter.
    deps.warn(`[AUTOMATION] auto-mode consent lookup failed: ${itemId}`);
    deps.reportError(err, itemId);
    return { ok: false };
  }
}

/** Test hook: reset the in-memory attempt counter between cases. */
export function resetAutoModeDraftAttempts(): void {
  autoModeDraftAttempts.clear();
  skipUntil.clear();
}

function pruneSkips(now: number): void {
  for (const [itemId, until] of skipUntil) {
    if (until <= now) skipUntil.delete(itemId);
  }
}

export interface AutoModeCandidate {
  id: string;
  sourceId: string;
}

/**
 * unattendedReplyBlock reasons that depend only on the stored row (written at
 * ingest), so they cannot lift during the lookback. The others (daily cap,
 * thread cap, org policy, own address) can, and are re-read every tick.
 */
const BLOCKS_FIXED_AT_INGEST: ReadonlySet<string> = new Set([
  "machine-or-list",
  "headers-unknown",
  "auto-submitted",
  "thread-unknown",
]);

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
  /** EmailMessage.linkedInboxAccountId (null = primary): consent is per inbox. Required. */
  linkedInboxAccountId: string | null;
  /** EmailMessage.threadId: one unattended reply per thread per 24h. Required. */
  threadId: string | null;
  /** EmailMessage.autoResponseHeaders (RFC 3834; null = not captured, refused). Required. */
  autoResponseHeaders: unknown;
}

export interface AutoModeSweepDeps {
  findCandidates: (userId: string, since: Date, take: number) => Promise<AutoModeCandidate[]>;
  findEmail: (userId: string, emailRowId: string) => Promise<AutoModeEmail | null>;
  /** True when an auto-reply or auto-mode ledger already claims this gmailId. */
  alreadyReplied: (userId: string, gmailId: string) => Promise<boolean>;
  isSingleRecipient: (to: string) => boolean;
  /** The shared unattended-reply guards (machine/list mail, own address, daily cap). */
  replyBlocked: (userId: string, email: AutoModeEmail) => Promise<string | null>;
  /** Does the user have any active approval at all? (cheap; checked first) */
  hasAnyConsent: (userId: string) => Promise<boolean>;
  /** Auto mode is on but nobody is approved: tell the user once. */
  onNoConsent: (userId: string) => Promise<void>;
  /**
   * The user's explicit consent for this recipient on this inbox
   * (unattended-consent.ts consentFor). null = none. Throwing = unknown.
   * Either way nothing is sent.
   */
  consent: (userId: string, query: ConsentQuery) => Promise<Consent | null>;
  /**
   * The checked draft (mail/unattended-reply-check.ts): a reply to send, a
   * hold (final for this mail: it stays with the user), or none (tried again).
   */
  draftReply: (
    email: { id: string; threadId: string | null; from: string; subject: string; body: string },
    userId: string,
    guideline: string,
  ) => Promise<UnattendedDraft>;
  /** Post-LLM race guard: does the email row still exist? */
  emailStillExists: (emailRowId: string) => Promise<boolean>;
  /**
   * Winner-only ledger create, stamped with the consent it relied on; null =
   * a concurrent tick already claimed it.
   */
  writeLedger: (
    userId: string,
    gmailId: string,
    toAddr: string,
    consent: Consent,
    /** The reply says the user will get back to them; its notice says so. */
    followUp?: boolean,
  ) => Promise<{ id: string } | null>;
  /** The send; the floor re-checks `consent` right before it leaves. */
  send: (
    userId: string,
    toAddr: string,
    subject: string,
    body: string,
    inReplyToEmailId: string,
    consent: Consent,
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
  /**
   * Save the user's to-do behind the reply's follow-up line (rule 11;
   * auto-reply-follow-up.ts). Called after the ledger and before the send; a
   * throw means the reply is not sent.
   */
  saveFollowUp: (
    userId: string,
    email: { id: string; gmailId: string; threadId: string | null; subject: string },
    toAddr: string,
  ) => Promise<{ id: string }>;
  /** The send failed: drop the to-do when nothing can have left, keep it otherwise. */
  dropFollowUp: (todoId: string, sendErr: unknown) => Promise<void>;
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
  // Nobody approved: nothing can be sent, so do not even read candidates.
  if (!(await deps.hasAnyConsent(userId))) {
    await deps.onNoConsent(userId);
    return;
  }
  const since = new Date(deps.now() - AUTO_MODE_LOOKBACK_MS);
  pruneSkips(deps.now());
  const candidates = await deps.findCandidates(userId, since, AUTO_MODE_CANDIDATES_PER_TICK);
  let drafts = 0;
  for (const item of candidates) {
    endIfStopping();
    if (drafts >= AUTO_MODE_MAX_PER_TICK) break;
    // Known no-grant: skip silently (logged once, when it was decided).
    if ((skipUntil.get(item.id) ?? 0) > deps.now()) continue;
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
        // Fixed when the row was written: do not re-read it every tick.
        if (BLOCKS_FIXED_AT_INGEST.has(blocked)) {
          skipUntil.set(item.id, deps.now() + AUTO_MODE_LOOKBACK_MS);
        }
        continue;
      }
      // The receiving server must have authenticated the sender (DMARC pass
      // for the From domain). Otherwise a spoofed known contact on a domain
      // without DMARC enforcement gets an LLM draft sent from the user's
      // address to the real contact. Unknown (null) is a refusal too.
      if (email.dmarcPass !== true) {
        deps.warn(`[AUTOMATION] auto-mode skip (sender-not-authenticated): ${item.id}`);
        // Fixed per row (written once at ingest): do not re-read it every tick.
        skipUntil.set(item.id, deps.now() + AUTO_MODE_LOOKBACK_MS);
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
      // Consent (epic #1844): only someone the user explicitly approved, on
      // this inbox, gets an unattended reply. The judge's autoEligible flag is
      // model-scored and can only narrow this set; the sent history only
      // suggests. Before any LLM spend.
      const lookup = await lookupConsent(
        deps,
        userId,
        { linkedInboxAccountId: email.linkedInboxAccountId, recipient: toAddr },
        item.id,
      );
      if (!lookup.ok) continue;
      const consent = lookup.consent;
      if (!consent) {
        deps.warn(`[AUTOMATION] auto-mode skip (no-consent): ${item.id}`);
        skipUntil.set(item.id, deps.now() + AUTO_MODE_LOOKBACK_MS);
        continue;
      }
      const attempts = autoModeDraftAttempts.get(item.id) ?? 0;
      if (attempts >= AUTO_MODE_MAX_DRAFT_ATTEMPTS) continue;
      drafts += 1;
      const draft = await deps.draftReply(
        {
          id: email.id,
          threadId: email.threadId,
          from: email.from,
          subject: email.subject,
          body: email.body || "",
        },
        userId,
        guideline,
      );
      if (draft.kind === "none") {
        autoModeDraftAttempts.set(item.id, attempts + 1);
        continue;
      }
      autoModeDraftAttempts.delete(item.id);
      // Held: no promise or unsupported claim leaves unattended (rule 11). Final
      // for this mail, which stays in the user's queue; not drafted again.
      if (draft.kind === "held") {
        deps.warn(`[AUTOMATION] auto-mode reply held (${draft.reason}): ${item.id}`);
        skipUntil.set(item.id, deps.now() + AUTO_MODE_LOOKBACK_MS);
        continue;
      }
      // Race guard mirroring the rule sweep: the LLM took seconds — skip if
      // the source row vanished (delete/reconcile).
      if (!(await deps.emailStillExists(email.id))) continue;
      endIfStopping();
      // Claimed, sent and noted as one: from here on a stop waits for it.
      await finishAlways(async () => {
        // Ledger BEFORE send — deliberately. The unique dedupeKey is the
        // cross-tick concurrency lock: an unattended DOUBLE-send is worse
        // than a missed one.
        const ledger = await deps.writeLedger(
          userId,
          email.gmailId,
          toAddr,
          consent,
          draft.followUp !== undefined,
        );
        if (!ledger) return;
        // "I'll get back to you" only with the user's to-do saved first (rule 11).
        let followUp: { id: string } | null = null;
        if (draft.followUp) {
          try {
            followUp = await deps.saveFollowUp(
              userId,
              {
                id: email.id,
                gmailId: email.gmailId,
                threadId: email.threadId,
                subject: email.subject,
              },
              toAddr,
            );
          } catch (saveErr) {
            // Not sent: the ledger says so, and the mail stays in the queue.
            await deps.markLedgerFailed(
              ledger.id,
              toAddr,
              email.gmailId,
              new FollowUpNotSavedError(),
            );
            throw saveErr;
          }
        }
        try {
          await deps.send(userId, toAddr, `Re: ${email.subject}`, draft.body, email.id, consent);
        } catch (sendErr) {
          // The ledger must not lie: rewrite it as a failure record so the
          // user is never told a reply went out when it didn't. No retry
          // (at-most-once holds); the item stays OPEN for the human lane.
          try {
            await deps.markLedgerFailed(ledger.id, toAddr, email.gmailId, sendErr);
          } finally {
            // Settled even when the failure record itself fails.
            if (followUp) await deps.dropFollowUp(followUp.id, sendErr);
          }
          // The conversation's one reply for 24h was taken meanwhile (another
          // mail in the same thread, this tick): an expected skip, not an error.
          if (sendErr instanceof AutoReplyThreadSlotError) {
            deps.warn(`[AUTOMATION] auto-mode skip (thread-slot ${sendErr.reason}): ${item.id}`);
            return;
          }
          throw sendErr;
        }
        // Klorn handled it — resolve the item so the queue stays clean.
        await deps.resolveItem(item.id);
      });
    } catch (err) {
      endIfBrokenOff();
      // Counted like an empty draft: a mail whose draft, check or lookup keeps
      // failing is tried AUTO_MODE_MAX_DRAFT_ATTEMPTS times, not every tick.
      autoModeDraftAttempts.set(item.id, (autoModeDraftAttempts.get(item.id) ?? 0) + 1);
      deps.warn(`[AUTOMATION] auto-mode reply failed for item ${item.id} (user ${userId})`);
      deps.reportError(err, item.id);
    }
  }
}
