/**
 * The session layer under the IMAP flag actions (step B1 of
 * docs/providers/unified-platform-plan.md) and the IMAP move actions (step B2).
 *
 * Naver and iCloud rate-limit parallel logins from one IP (imap-scheduler.ts),
 * and a ban on our egress IP would stop polling for every user of the provider.
 * Callers burst, though: bulk read/unread runs up to 100 calls through
 * Promise.all, promo auto-read fires per new SILENT mail, an MCP batch is
 * dispatched concurrently. So a call never opens its own login:
 *
 *   1. Coalescing. Operations are queued per linked account; ONE worker opens
 *      ONE session, drains everything queued for that account (also what
 *      arrives while it is logging in or working), then logs out. Consecutive
 *      operations that want the same change become one STORE and one read-back;
 *      consecutive moves to the same destination become one UID MOVE
 *      (imap-move-run.ts). Order is preserved. Every caller still gets its own
 *      result. A session handles at most MAX_OPS_PER_IMAP_SESSION operations; the
 *      rest wait for the next login. One mailbox is selected at a time
 *      (imap-mailbox-switch.ts), and before any run touches a UID the live
 *      UIDVALIDITY of its mailbox is compared with the stored one (B2).
 *   2. Global cap. At most MAX_CONCURRENT_IMAP_ACTION_SESSIONS sessions run at
 *      once across all accounts. The poller is unaffected.
 *   3. Auth cooldown. After a rejected login, actions for that credential
 *      answer `{ error }` without connecting until IMAP_AUTH_COOLDOWN_MS has
 *      passed or the user reconnects (a new stored cipher is a new credential).
 *      Logged once per cooldown, not once per call. A login refused for the
 *      moment (RFC 5530 UNAVAILABLE, LIMIT, INUSE, SERVERBUG) is not a rejected
 *      password: it pauses the actions only IMAP_TRANSIENT_PAUSE_MS, with the
 *      retryable answer, and the poll does not read that pause.
 *   4. Reporting. Transport failures and logins refused for the moment reach
 *      Sentry at most once per account per IMAP_TRANSPORT_CAPTURE_INTERVAL_MS;
 *      otherwise they are a warn log.
 *
 * One queue per account, for everything (step B3): the flag actions above and the
 * one-shot tasks below (SMTP sends, draft and Sent-copy APPENDs, reply-header
 * reads) for the same linked account run through the SAME per-row chain, one at a
 * time, in either order. The poller is separate and unaffected. A task also
 * takes one of the same global session slots for its whole duration, shares the
 * auth cooldown (an SMTP login rejection stops the flag actions and the reverse),
 * and is bounded in time, because a user waits on it and its effect is a mail:
 *
 *   - TASK_QUEUE_WAIT_MS: waiting for its turn. Past it the caller gets `{ error }`
 *     saying the mailbox was busy and nothing was sent or saved, and the task is
 *     never started afterwards, so a "busy" answer can never become a late send.
 *   - MAX_OUTSTANDING_TASKS_PER_USER: tasks a user may have queued or running.
 *     A held mail (withPatience, held-line.ts) is exempt from this limit and waits
 *     PATIENT_QUEUE_WAIT_MS: nobody waits for its answer, and one leaves at a time.
 *   - TASK_TOTAL_TIMEOUT_MS: a running task's whole duration. Past it the
 *     connection is closed (the task's AbortSignal) and the caller is told the
 *     outcome is unconfirmed.
 *
 * State is per process (in-memory) on purpose: Render runs one instance, and a
 * second instance only doubles the caps, it does not break them.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { ImapFlow } from "imapflow";
import { captureDbFailure, logDbFailure } from "../../report-db-failure.js";
import { Semaphore } from "../../semaphore.js";
import { createImapClient, endImapSession } from "../imap-connection.js";
import type { ImapProviderConfig } from "../imap-providers.js";
import { IMAP_THROTTLED_CODE } from "../imap-throttled.js";
import { checkLiveValidity, resetUidValidityLogState } from "../imap-uidvalidity.js";
import { isSmtpAuthRejection } from "../smtp-transport.js";
import { fail } from "./action-failure.js";
import { applyFlagRun, type FlagChange, type ServerOutcome, sameChange } from "./imap-flags.js";
import { createFolderFinder } from "./imap-folders.js";
import { createMailboxSwitch } from "./imap-mailbox-switch.js";
import {
  type MoveOp,
  type MoveOpResult,
  type RunContext,
  runMoveRun,
  sameMoveRun,
} from "./imap-move-run.js";
import type { MailActionFailure } from "./types.js";

// A user is waiting on the route: fail fast rather than imapflow's defaults
// (90 s connect, 16 s greeting, 300 s socket inactivity).
export const IMAP_ACTION_CONNECT_TIMEOUT_MS = 10_000;
export const IMAP_ACTION_GREETING_TIMEOUT_MS = 10_000;
export const IMAP_ACTION_SOCKET_TIMEOUT_MS = 15_000;

export const MAX_CONCURRENT_IMAP_ACTION_SESSIONS = 3;
export const MAX_OPS_PER_IMAP_SESSION = 200;
export const IMAP_AUTH_COOLDOWN_MS = 15 * 60_000;
/**
 * The pause after a login refused for the moment. Short, because nothing about
 * the password was learned and the user may retry; not zero, because promo
 * auto-read and the autonomous agent call markAsRead one mail after another, and
 * without it each call would be one more refused LOGIN from our egress IP.
 */
export const IMAP_TRANSIENT_PAUSE_MS = 60_000;
export const IMAP_TRANSPORT_CAPTURE_INTERVAL_MS = 10 * 60_000;

// One-shot tasks (step B3). Worst case for a caller: TASK_QUEUE_WAIT_MS waiting
// plus TASK_TOTAL_TIMEOUT_MS running, under a typical 100 s request limit.
export const TASK_QUEUE_WAIT_MS = 20_000;
/** For a held mail; short enough that a row is never taken for one cut off mid-send. */
export const PATIENT_QUEUE_WAIT_MS = 60_000;
export const TASK_TOTAL_TIMEOUT_MS = 60_000;
export const MAX_OUTSTANDING_TASKS_PER_USER = 10;

const INBOX = "INBOX";

/** Everything a session needs about one mailbox; the password is plaintext. */
export interface SessionAccount {
  userId: string;
  rowId: string;
  email: string;
  host: string;
  password: string;
  /** Identifies THIS credential: row id plus the stored cipher. */
  credentialKey: string;
  /** The INBOX UIDVALIDITY the poller stored; null = never recorded (actions on UIDs are refused). */
  inboxUidValidity: string | null;
}

export interface FlagOp {
  uid: number;
  change: FlagChange;
}

/** A server outcome, or the failure to hand straight back to the caller. */
export type OpResult = ServerOutcome | MailActionFailure;

interface FlagQueued {
  kind: "flag";
  op: FlagOp;
  settle: (result: OpResult) => void;
}

interface MoveQueued {
  kind: "move";
  op: MoveOp;
  settle: (result: MoveOpResult) => void;
}

type Queued = FlagQueued | MoveQueued;

interface AccountQueue {
  account: SessionAccount;
  pending: readonly Queued[];
}

/** Keyed by linked account row id. An entry exists exactly while a worker runs. */
const queues = new Map<string, AccountQueue>();
/** credentialKey -> epoch ms the cooldown ends. */
const authCooldownUntil = new Map<string, number>();
/** credentialKey -> epoch ms the pause after a login refused for the moment ends. Actions only. */
const transientPauseUntil = new Map<string, number>();
/** rowId -> epoch ms of the last transport failure sent to Sentry. */
const lastTransportCapture = new Map<string, number>();
/** rowId -> the tail of that account's chain. Never rejects. Present while work is queued. */
const rowChains = new Map<string, Promise<void>>();
/** userId -> tasks queued or running (B3 one-shot tasks only). */
const outstandingTasks = new Map<string, number>();
let sessionSlots = new Semaphore(MAX_CONCURRENT_IMAP_ACTION_SESSIONS);

/** Test hook: forget every queue, chain, cooldown and throttle. */
export function resetImapSessionState(): void {
  queues.clear();
  rowChains.clear();
  outstandingTasks.clear();
  authCooldownUntil.clear();
  transientPauseUntil.clear();
  lastTransportCapture.clear();
  resetUidValidityLogState();
  sessionSlots = new Semaphore(MAX_CONCURRENT_IMAP_ACTION_SESSIONS);
}

/**
 * Run `work` as the next piece of work on this account, after everything queued
 * for it before, whichever kind. One chain per linked account row.
 */
function serially<T>(rowId: string, work: () => Promise<T>): Promise<T> {
  const previous = rowChains.get(rowId) ?? Promise.resolve();
  const run = previous.then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  rowChains.set(rowId, tail);
  tail.then(() => {
    if (rowChains.get(rowId) === tail) rowChains.delete(rowId);
  });
  return run;
}

/**
 * Resolves when nothing is queued or running on this mailbox, or after `maxMs`.
 * What joins meanwhile is waited for too, so a caller never gets ahead of it.
 */
export async function mailboxIdle(rowId: string, maxMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      over = true;
      resolve();
    }, maxMs);
    timer.unref?.();
  });
  for (let tail = rowChains.get(rowId); tail && !over; tail = rowChains.get(rowId)) {
    await Promise.race([tail, limit]);
  }
  clearTimeout(timer);
}

const patience = new AsyncLocalStorage<true>();

/** The tasks `run` starts are not turned away for a crowd, and wait longer for their turn. */
export function withPatience<T>(run: () => Promise<T>): Promise<T> {
  return patience.run(true, run);
}

const authFailure = (label: string): MailActionFailure =>
  fail(`${label} rejected the saved app password. Reconnect your ${label} mailbox in Settings.`);

function isAuthFailure(err: unknown): boolean {
  const e = err as {
    authenticationFailed?: unknown;
    serverResponseCode?: unknown;
    code?: unknown;
  } | null;
  if (e?.serverResponseCode === "AUTHENTICATIONFAILED") return true;
  // imapflow 1.x marks every failed LOGIN `authenticationFailed`, a throttled one
  // too (Microsoft 365's "Request is throttled" BAD, code ETHROTTLE). The server
  // asked to wait; it did not refuse the password, so it must not count towards
  // the login backoff (imap-auth-backoff.ts) or ask the user to reconnect.
  if (e?.code === IMAP_THROTTLED_CODE) return false;
  return e?.authenticationFailed === true;
}

/**
 * The same test for the generic poller (imap-accounts.ts): any refused login,
 * for the credentials or for the moment. Which of the two is `isImapCredentialRefusal`.
 */
export const isImapAuthFailure = isAuthFailure;

/**
 * RFC 5530 response codes a server attaches to a refused LOGIN that is about the
 * moment, not the password (busy, rate limit, its own bug). imapflow marks every
 * refused LOGIN `authenticationFailed`, so these must not read as "revoked".
 */
const TRANSIENT_LOGIN_REFUSALS = new Set(["UNAVAILABLE", "LIMIT", "INUSE", "SERVERBUG"]);

/**
 * The RFC 5530 code (upper case, one of TRANSIENT_LOGIN_REFUSALS) of a login
 * refused for the moment, or null for anything else. Safe to log: it is never
 * the server's own text. The connect wizard (imap-verify-failure.ts) and the
 * poll's failure kind (imap-poll-failures.ts) read refusals through this too.
 */
export function imapTransientRefusalCode(err: unknown): string | null {
  if (!isAuthFailure(err)) return null;
  const code = (err as { serverResponseCode?: unknown } | null)?.serverResponseCode;
  if (typeof code !== "string") return null;
  const upper = code.toUpperCase();
  return TRANSIENT_LOGIN_REFUSALS.has(upper) ? upper : null;
}

/**
 * A refused login that is about the credentials: only the user can fix it. The
 * one test the poll (sync-error-code.ts `isCredentialRefusal`) and the actions
 * share, so a busy server neither pauses the actions for the credential cooldown
 * nor tells the user the password was refused.
 */
export function isImapCredentialRefusal(err: unknown): boolean {
  return isAuthFailure(err) && imapTransientRefusalCode(err) === null;
}

/** Is this credential (row id plus stored cipher) paused after a rejected login? Shared with the poller. */
export function isCredentialCoolingDown(credentialKey: string): boolean {
  const until = authCooldownUntil.get(credentialKey);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    authCooldownUntil.delete(credentialKey);
    return false;
  }
  return true;
}

/**
 * Start the shared cooldown from the poller (generic IMAP, step B4): a rejected login
 * found by a poll pauses the actions for that credential, and one found by an
 * action pauses the poll, because they read the same map.
 */
export function startCredentialCooldown(
  provider: ImapProviderConfig,
  rowId: string,
  credentialKey: string,
): void {
  const now = Date.now();
  for (const [key, until] of authCooldownUntil) {
    if (until <= now) authCooldownUntil.delete(key);
  }
  authCooldownUntil.set(credentialKey, now + IMAP_AUTH_COOLDOWN_MS);
  console.warn(
    `[${provider.logScope}] login rejected for row ${rowId}; pausing this mailbox for ${IMAP_AUTH_COOLDOWN_MS / 60_000} min`,
  );
}

/** Is `key` paused in `pauses` now? Forgets an entry that has ended. */
function isPaused(pauses: Map<string, number>, key: string): boolean {
  const until = pauses.get(key);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    pauses.delete(key);
    return false;
  }
  return true;
}

/** Record a pause for `key` until `now + ms`, forgetting entries that have ended. */
function pauseUntil(pauses: Map<string, number>, key: string, ms: number): void {
  const now = Date.now();
  for (const [other, until] of pauses) {
    if (until <= now) pauses.delete(other);
  }
  pauses.set(key, now + ms);
}

/** The retryable answer: the server could not be reached, or refused the login for the moment. */
const tryAgainFailure = (label: string): MailActionFailure =>
  fail(`Could not reach ${label}. Try again shortly.`);

/**
 * The answer for an account whose credential was rejected recently (or whose
 * login was refused for the moment, a minute ago), or null. Flag actions and B3
 * tasks share it, so a revoked app password stops every path.
 */
function cooldownFailure(
  provider: ImapProviderConfig,
  account: SessionAccount,
): MailActionFailure | null {
  if (isPaused(authCooldownUntil, account.credentialKey)) return authFailure(provider.label);
  if (isPaused(transientPauseUntil, account.credentialKey)) return tryAgainFailure(provider.label);
  return null;
}

function startCooldown(provider: ImapProviderConfig, account: SessionAccount): void {
  pauseUntil(authCooldownUntil, account.credentialKey, IMAP_AUTH_COOLDOWN_MS);
  console.warn(
    `[${provider.logScope}] action refused — login rejected for row ${account.rowId}; pausing actions for this mailbox for ${IMAP_AUTH_COOLDOWN_MS / 60_000} min`,
  );
}

function shouldCapture(rowId: string): boolean {
  const now = Date.now();
  const last = lastTransportCapture.get(rowId);
  if (last !== undefined && now - last < IMAP_TRANSPORT_CAPTURE_INTERVAL_MS) return false;
  for (const [key, at] of lastTransportCapture) {
    if (now - at >= IMAP_TRANSPORT_CAPTURE_INTERVAL_MS) lastTransportCapture.delete(key);
  }
  lastTransportCapture.set(rowId, now);
  return true;
}

/**
 * Telemetry is best-effort: a capture that throws (transport down, bad DSN)
 * must never decide whether a caller gets its result.
 */
function captureSafely(err: unknown, context: Parameters<typeof captureDbFailure>[2]): void {
  try {
    captureDbFailure("[imap] action failure", err, context);
  } catch (captureFailure) {
    logDbFailure("[imap-session] error capture failed", captureFailure);
  }
}

/** The server rejected this credential: start the shared cooldown, answer the reconnect error. */
function rejectLogin(provider: ImapProviderConfig, account: SessionAccount): MailActionFailure {
  startCooldown(provider, account);
  return authFailure(provider.label);
}

/**
 * A session failure that is not a rejected login: log once, report to Sentry at
 * most once per account per interval, answer the generic transport error. Only
 * the error's facts are logged and reported (class, code, status, message
 * length): imapflow and nodemailer errors can quote a recipient or a mailbox.
 */
function softFailure(
  err: unknown,
  provider: ImapProviderConfig,
  account: SessionAccount,
): MailActionFailure {
  logDbFailure("[imap] action session failed", err, {
    ids: { logScope: provider.logScope, rowId: account.rowId },
  });
  if (shouldCapture(account.rowId)) {
    captureSafely(err, {
      tags: { scope: `${provider.logScope}.action` },
      extra: { userId: account.userId, linkedInboxAccountId: account.rowId },
    });
  }
  return tryAgainFailure(provider.label);
}

/**
 * A login refused for the moment (RFC 5530 UNAVAILABLE, LIMIT, INUSE, SERVERBUG;
 * the poll reads it as "throttled"): not a rejected password, so no credential
 * cooldown and no reconnect copy. A soft failure, plus IMAP_TRANSIENT_PAUSE_MS
 * without connecting, which the poll does not read: these codes carry no retry
 * time, and the automatic callers (promo auto-read, the autonomous agent) would
 * otherwise log in once per mail.
 */
function refusedForTheMoment(
  err: unknown,
  provider: ImapProviderConfig,
  account: SessionAccount,
): MailActionFailure {
  pauseUntil(transientPauseUntil, account.credentialKey, IMAP_TRANSIENT_PAUSE_MS);
  console.warn(
    `[${provider.logScope}] login refused for the moment for row ${account.rowId}; pausing actions for this mailbox for ${IMAP_TRANSIENT_PAUSE_MS / 1000} s`,
  );
  return softFailure(err, provider, account);
}

/** One failure for the whole session: log (and capture) once, not per caller. */
function sessionFailure(
  err: unknown,
  provider: ImapProviderConfig,
  account: SessionAccount,
): MailActionFailure {
  if (isImapCredentialRefusal(err)) return rejectLogin(provider, account);
  if (isAuthFailure(err)) return refusedForTheMoment(err, provider, account);
  return softFailure(err, provider, account);
}

/**
 * An authenticated IMAP session with the action timeouts, ended whatever happens
 * (LOGOUT, then a hard close). No mailbox is selected: callers that need one lock
 * it themselves. Aborting `signal` hard-closes the connection, which makes any
 * pending command fail at once.
 */
export async function withImapClient<T>(
  provider: ImapProviderConfig,
  account: SessionAccount,
  run: (client: ImapFlow) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new Error("aborted before the session started");
  const client = createImapClient({
    provider,
    host: account.host,
    email: account.email,
    password: account.password,
    socketTimeout: IMAP_ACTION_SOCKET_TIMEOUT_MS,
    connectionTimeout: IMAP_ACTION_CONNECT_TIMEOUT_MS,
    greetingTimeout: IMAP_ACTION_GREETING_TIMEOUT_MS,
    accountId: account.rowId,
  });
  const abort = () => client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await client.connect();
    return await run(client);
  } finally {
    signal?.removeEventListener("abort", abort);
    await endImapSession(client);
  }
}

function takeBatch(rowId: string, max: number): readonly Queued[] {
  const queue = queues.get(rowId);
  if (!queue) return [];
  queues.set(rowId, { account: queue.account, pending: queue.pending.slice(max) });
  return queue.pending.slice(0, max);
}

type Run =
  | { kind: "flag"; items: readonly FlagQueued[] }
  | { kind: "move"; items: readonly MoveQueued[] };

function joinsRun(run: Run, item: Queued): boolean {
  const head = run.items[0];
  if (run.kind === "flag" && item.kind === "flag") {
    return sameChange((head as FlagQueued).op.change, item.op.change);
  }
  if (run.kind === "move" && item.kind === "move") {
    return sameMoveRun((head as MoveQueued).op, item.op);
  }
  return false;
}

/** Split into maximal consecutive runs wanting the same thing (order kept). */
function splitRuns(batch: readonly Queued[]): Run[] {
  return batch.reduce<Run[]>((runs, item) => {
    const last = runs[runs.length - 1];
    if (last && joinsRun(last, item)) {
      const joined = { ...last, items: [...last.items, item] } as Run;
      return [...runs.slice(0, -1), joined];
    }
    const fresh: Run =
      item.kind === "flag" ? { kind: "flag", items: [item] } : { kind: "move", items: [item] };
    return [...runs, fresh];
  }, []);
}

async function runFlagRun(ctx: RunContext, items: readonly FlagQueued[]): Promise<void> {
  const { provider, account } = ctx;
  const live = await ctx.mailboxes.open(INBOX);
  const refusal = checkLiveValidity(provider, account.rowId, account.inboxUidValidity, live);
  if (refusal) {
    for (const item of items) item.settle(refusal);
    return;
  }
  const outcomes = await applyFlagRun(
    ctx.client,
    items.map((item) => item.op.uid),
    items[0].op.change,
  );
  for (const item of items) item.settle(outcomes.get(item.op.uid) ?? "missing");
}

async function runMoves(ctx: RunContext, items: readonly MoveQueued[]): Promise<void> {
  const results = await runMoveRun(
    ctx,
    items.map((item) => item.op),
  );
  for (const item of items) item.settle(results.get(item.op.uid) ?? { status: "refused" });
}

async function runBatch(ctx: RunContext, batch: readonly Queued[]): Promise<void> {
  for (const run of splitRuns(batch)) {
    if (run.kind === "flag") await runFlagRun(ctx, run.items);
    else await runMoves(ctx, run.items);
  }
}

/** Settle the batch in flight and everything still waiting with one failure. */
function failAll(rowId: string, inFlight: readonly Queued[], failure: MailActionFailure): void {
  const queue = queues.get(rowId);
  const waiting = queue?.pending ?? [];
  if (queue) queues.set(rowId, { account: queue.account, pending: [] });
  // settle() is a promise resolver: settling an already settled caller is a no-op,
  // so results of runs that finished before the failure are kept.
  for (const item of [...inFlight, ...waiting]) item.settle(failure);
}

async function runSession(provider: ImapProviderConfig, rowId: string): Promise<void> {
  const queue = queues.get(rowId);
  if (!queue) return;
  const { account } = queue;
  const cooling = cooldownFailure(provider, account);
  if (cooling) {
    failAll(rowId, [], cooling);
    return;
  }
  let inFlight: readonly Queued[] = [];
  let handled = 0;
  try {
    await withImapClient(provider, account, async (client) => {
      const ctx: RunContext = {
        provider,
        account,
        client,
        mailboxes: createMailboxSwitch(client),
        folders: createFolderFinder(client),
      };
      try {
        while (handled < MAX_OPS_PER_IMAP_SESSION) {
          // Taken AFTER the login, so everything queued while connecting joins.
          inFlight = takeBatch(rowId, MAX_OPS_PER_IMAP_SESSION - handled);
          if (inFlight.length === 0) return;
          handled += inFlight.length;
          await runBatch(ctx, inFlight);
        }
      } finally {
        ctx.mailboxes.release();
      }
    });
  } catch (err) {
    // The failure is decided first, but callers are settled in a finally: if
    // building it throws (a log sink, anything), they still get an answer
    // instead of waiting forever. The throw then reaches drain()'s handler.
    let failure = fail(`Could not reach ${provider.label}. Try again shortly.`);
    try {
      failure = sessionFailure(err, provider, account);
    } finally {
      failAll(rowId, inFlight, failure);
    }
  }
}

async function drain(provider: ImapProviderConfig, rowId: string): Promise<void> {
  try {
    for (;;) {
      const queue = queues.get(rowId);
      if (!queue || queue.pending.length === 0) return;
      await sessionSlots.acquire();
      try {
        await runSession(provider, rowId);
      } finally {
        sessionSlots.release();
      }
    }
  } catch (err) {
    // Not reachable in normal operation; a caller must never be left waiting,
    // so everyone is settled BEFORE anything is reported.
    failAll(rowId, [], fail(`Could not reach ${provider.label}. Try again shortly.`));
    logDbFailure("[imap] action worker crashed", err, {
      ids: { logScope: provider.logScope, rowId },
    });
    captureSafely(err, { tags: { scope: `${provider.logScope}.action-worker` } });
  } finally {
    queues.delete(rowId);
  }
}

/** Run `work` while holding one of the global action-session slots. */
async function withSessionSlot<T>(work: () => Promise<T>): Promise<T> {
  const slots = sessionSlots;
  await slots.acquire();
  try {
    return await work();
  } finally {
    slots.release();
  }
}

/** Queue one operation for `account`; resolves with its own result. Never rejects. */
function submit<R>(
  provider: ImapProviderConfig,
  account: SessionAccount,
  build: (settle: (result: R | MailActionFailure) => void) => Queued,
): Promise<R | MailActionFailure> {
  const cooling = cooldownFailure(provider, account);
  if (cooling) return Promise.resolve(cooling);
  return new Promise<R | MailActionFailure>((settle) => {
    const existing = queues.get(account.rowId);
    // The newest snapshot wins: a password rotated while ops were queued is
    // used by the next session.
    queues.set(account.rowId, {
      account,
      pending: [...(existing?.pending ?? []), build(settle)],
    });
    if (!existing) {
      // drain() handles its own failures; this is the last net, so a detached
      // worker can never become an unhandled rejection.
      serially(account.rowId, () => drain(provider, account.rowId)).catch((err) => {
        logDbFailure("[imap] action worker failed", err, { ids: { logScope: provider.logScope } });
      });
    }
  });
}

/**
 * Queue one flag change for `account` and resolve with its own result. Never
 * rejects. Opens no connection itself: the account's worker does, once for the
 * whole burst.
 */
export function submitFlagOp(
  provider: ImapProviderConfig,
  account: SessionAccount,
  op: FlagOp,
): Promise<OpResult> {
  return submit<ServerOutcome>(provider, account, (settle) => ({ kind: "flag", op, settle }));
}

/** Queue one move (step B2); same contract as `submitFlagOp`, coalesced per destination. */
export function submitMoveOp(
  provider: ImapProviderConfig,
  account: SessionAccount,
  op: MoveOp,
): Promise<MoveOpResult> {
  return submit<MoveOpResult>(provider, account, (settle) => ({ kind: "move", op, settle }));
}

// --- one-shot tasks (step B3) -------------------------------------------------

const busyFailure = (provider: ImapProviderConfig): MailActionFailure =>
  fail(
    `${provider.label} is busy with your other requests. Nothing was sent or saved; try again shortly.`,
  );

const timeoutFailure = (provider: ImapProviderConfig): MailActionFailure =>
  fail(
    `${provider.label} did not answer in time. The action may or may not have completed; check your mailbox before trying again.`,
  );

/**
 * The answer for an error a task threw: a rejected login (IMAP or SMTP), an IMAP
 * login refused for the moment (as in `sessionFailure`), or a soft failure.
 */
function failureFor(
  err: unknown,
  provider: ImapProviderConfig,
  account: SessionAccount,
): MailActionFailure {
  if (isImapCredentialRefusal(err) || isSmtpAuthRejection(err)) {
    return rejectLogin(provider, account);
  }
  if (isAuthFailure(err)) return refusedForTheMoment(err, provider, account);
  return softFailure(err, provider, account);
}

/**
 * Record a failure that must not change the caller's result (the Sent copy of a
 * message that already went out): a rejected login still starts the shared
 * cooldown (a login refused for the moment, the short pause), anything else is
 * logged and reported like any session failure.
 */
export function noteSideFailure(
  err: unknown,
  provider: ImapProviderConfig,
  account: SessionAccount,
): void {
  failureFor(err, provider, account);
}

function adjustOutstanding(userId: string, delta: number): void {
  const next = (outstandingTasks.get(userId) ?? 0) + delta;
  if (next <= 0) outstandingTasks.delete(userId);
  else outstandingTasks.set(userId, next);
}

/** What `runAccountTask` hands a task. */
export interface TaskContext {
  /**
   * Aborted at TASK_TOTAL_TIMEOUT_MS. A task closes whatever connection it holds
   * when it fires and does nothing further once it is aborted: the caller has
   * already been told the outcome is unconfirmed.
   */
  signal: AbortSignal;
  /**
   * Register work to run AFTER the caller has its result, while still holding the
   * account's turn and a session slot (the Sent copy of a message that has gone
   * out). It is not part of the total timeout, so it cannot turn a finished task
   * into a timed-out one, and it must bound itself. Never run for a task that
   * timed out; a failure in it is noted, never reported to the caller.
   */
  afterResult(work: () => Promise<void>): void;
}

export interface TaskOptions {
  /** The answer when the total deadline passes. Default: a generic "did not answer in time". */
  onTimeout?: MailActionFailure;
}

/**
 * Run the task under TASK_TOTAL_TIMEOUT_MS. At the deadline the task's signal is
 * aborted (it closes its connection) and the caller gets `timeoutAnswer`; the
 * task's own late outcome, or failure, is ignored and not reported again.
 */
async function runBounded<T>(
  provider: ImapProviderConfig,
  account: SessionAccount,
  task: (context: TaskContext) => Promise<T>,
  afterResult: (work: () => Promise<void>) => void,
  timeoutAnswer: MailActionFailure,
): Promise<{ result: T | MailActionFailure; timedOut: boolean }> {
  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<MailActionFailure>((resolve) => {
    deadline = setTimeout(() => {
      controller.abort();
      resolve(timeoutAnswer);
    }, TASK_TOTAL_TIMEOUT_MS);
  });
  const finished = Promise.resolve()
    .then(() => task({ signal: controller.signal, afterResult }))
    .catch(
      (err: unknown): MailActionFailure =>
        controller.signal.aborted ? timeoutAnswer : failureFor(err, provider, account),
    );
  try {
    const result = await Promise.race([finished, expired]);
    return { result, timedOut: controller.signal.aborted };
  } finally {
    clearTimeout(deadline);
  }
}

async function runFollowUp(
  work: () => Promise<void>,
  provider: ImapProviderConfig,
  account: SessionAccount,
): Promise<void> {
  try {
    await work();
  } catch (err) {
    noteSideFailure(err, provider, account);
  }
}

/**
 * Run `task` as the next piece of work on `account`, through the account's one
 * queue and holding a global session slot. Resolves with the task's result, or
 * with `{ error }` when the account is cooling down, the user has too many tasks
 * outstanding, the mailbox stayed busy past TASK_QUEUE_WAIT_MS (the task is then
 * never run), the task threw, or it exceeded TASK_TOTAL_TIMEOUT_MS. Never rejects.
 */
export function runAccountTask<T>(
  provider: ImapProviderConfig,
  account: SessionAccount,
  task: (context: TaskContext) => Promise<T>,
  options: TaskOptions = {},
): Promise<T | MailActionFailure> {
  const cooling = cooldownFailure(provider, account);
  if (cooling) return Promise.resolve(cooling);
  const patient = patience.getStore() === true;
  const open = outstandingTasks.get(account.userId) ?? 0;
  if (!patient && open >= MAX_OUTSTANDING_TASKS_PER_USER) {
    return Promise.resolve(busyFailure(provider));
  }
  adjustOutstanding(account.userId, 1);

  return new Promise<T | MailActionFailure>((resolve) => {
    let turn: "queued" | "running" | "expired" = "queued";
    let finished = false;
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: T | MailActionFailure) => {
      if (finished) return;
      finished = true;
      clearTimeout(waitTimer);
      adjustOutstanding(account.userId, -1);
      resolve(result);
    };
    waitTimer = setTimeout(
      () => {
        if (turn !== "queued") return;
        turn = "expired";
        finish(busyFailure(provider));
      },
      patient ? PATIENT_QUEUE_WAIT_MS : TASK_QUEUE_WAIT_MS,
    );

    const takeTurn = async (): Promise<void> => {
      if (turn === "expired") return;
      // Checked again on our turn: the task ahead of us may have been rejected.
      const coolingNow = cooldownFailure(provider, account);
      if (coolingNow) {
        turn = "expired";
        finish(coolingNow);
        return;
      }
      await withSessionSlot(async () => {
        if (turn === "expired") return;
        turn = "running";
        clearTimeout(waitTimer);
        const after: { work?: () => Promise<void> } = {};
        const { result, timedOut } = await runBounded(
          provider,
          account,
          task,
          (work) => {
            after.work = work;
          },
          options.onTimeout ?? timeoutFailure(provider),
        );
        finish(result);
        // The caller has its answer; the follow-up still holds the turn and the slot.
        if (after.work && !timedOut) await runFollowUp(after.work, provider, account);
      });
    };
    serially(account.rowId, takeTurn).catch((err: unknown) => {
      finish(softFailure(err, provider, account));
    });
  });
}
