/**
 * Generalized IMAP integration (Phase 2 of the multi-provider plan;
 * formerly naver-imap.ts — Naver-only until then).
 *
 * Providers without a production REST API (Naver, iCloud) support IMAP with
 * a per-app password the user generates in their account security settings
 * (NOT the account password) and pastes into Klorn's settings page. Which
 * providers exist, their hosts, dedup-key prefixes, and error copy live in
 * imap-providers.ts — this module owns only the IMAP conversation.
 *
 * Two entry points:
 *   - verifyImapCredentials — short LOGIN+LOGOUT roundtrip used by the
 *                             connect route to fail loudly on a wrong
 *                             password.
 *   - syncImapInbox         — lists recent messages, downloads the bodies it does
 *                             not have yet (imap-body-gate.ts) and hands each to the
 *                             shared persist path (persistGmailEmail), which
 *                             owns dedup, judge + attention mirroring, and
 *                             PUSH interrupts — identical to Gmail ingest.
 *
 * Free Render tier note: we do NOT use IMAP IDLE (persistent connection
 * holding) because the dyno can sleep and the connection lock interacts
 * badly with the cron-based scheduler. Each sync opens, fetches, closes.
 */

import { listUnsubscribeAllOpenTo } from "../config.js";
import {
  BackgroundStoppedError,
  endIfBrokenOff,
  endIfStopping,
  isBackgroundStopped,
  openCallSignal,
  untilBrokenOff,
} from "../handover/stop-signal.js";
import { persistGmailEmail, resyncStoredEmail } from "../judge/email-firewall.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  needsAttachmentScan,
  rememberAttachmentScan,
  wasAttachmentScanned,
} from "./attachment-scan-gate.js";
import { formatMailbox } from "./email-address.js";
import type { RawEmailAttachment } from "./email-attachments.js";
import { fetchCapReached, GENERIC_TEXT_FETCH_BYTES, textBodyPart } from "./generic-imap-bounds.js";
import { collectImapAttachmentParts, imapRawAttachments } from "./imap-attachments.js";
import {
  decodeImapBody,
  type ImapBody,
  MAX_HEADER_BYTES,
  parseHeaderLines,
  parseParams,
} from "./imap-body.js";
import { type BodyGateScope, rememberBodyRead, splitWindow } from "./imap-body-gate.js";
import { createImapClient, endImapSession } from "./imap-connection.js";
import {
  capStored,
  envelopeDate,
  envelopeMessageId,
  envelopeSubject,
  MAX_STORED_CC_LENGTH,
} from "./imap-envelope.js";
import { imapHeaderFields, listUnsubscribeFromImapHeaders } from "./imap-list-unsubscribe.js";
import { formatImapMessageId } from "./imap-message-id.js";
import { reconcileInboxValidity, removeRecentlyMovedRows } from "./imap-poll-guards.js";
import type { ImapProviderConfig } from "./imap-providers.js";
import { liveUidValidity } from "./imap-uidvalidity.js";
import { classifyVerifyFailure, type VerifyFailure } from "./imap-verify-failure.js";
import { MAX_STORED_BODY_CHARS, snippetFromBody } from "./stored-mail-text.js";
import type { StoredMail } from "./stored-mails.js";

interface VerifyArgs {
  provider: ImapProviderConfig;
  email: string;
  password: string;
  host: string; // "imap.naver.com:993"
}

export {
  IMAP_UNREACHABLE_MESSAGE,
  IMAP_VERIFY_FAILED_MESSAGE,
  type VerifyFailureCode,
} from "./imap-verify-failure.js";

type VerifyResult = { ok: true } | VerifyFailure;

export async function verifyImapCredentials(args: VerifyArgs): Promise<VerifyResult> {
  try {
    const client = createImapClient({
      provider: args.provider,
      host: args.host,
      email: args.email,
      password: args.password,
      // Connection should fail fast — the settings UI is waiting on this.
      socketTimeout: 12_000,
    });
    try {
      await client.connect();
      // SELECT INBOX to confirm read access — not all credential errors
      // surface at LOGIN; some only manifest on the first SELECT.
      const lock = await client.getMailboxLock("INBOX");
      lock.release();
      return { ok: true };
    } finally {
      await endImapSession(client);
    }
  } catch (err) {
    return classifyVerifyFailure(err, args);
  }
}

interface SyncArgs {
  provider: ImapProviderConfig;
  userId: string;
  email: string;
  password: string; // plaintext (decrypted by caller)
  host: string;
  // The LinkedInboxAccount row this mailbox belongs to (Phase 0b). Stamped on
  // every EmailMessage so IMAP mail carries real provenance instead of being
  // indistinguishable from primary-account mail.
  linkedInboxAccountId?: string;
  // The INBOX UIDVALIDITY stored on that row (step B2), so the poll can tell a
  // renumbered mailbox from an unchanged one. Null/absent = none recorded yet.
  inboxUidValidity?: string | null;
  // Step B2b, from the same row: a reset seen on an earlier poll and when, and when
  // the last repair ran (imap-uidvalidity-reset.ts). Null/absent = none.
  inboxUidValidityPending?: string | null;
  inboxUidValidityPendingAt?: Date | null;
  inboxUidValidityResetAt?: Date | null;
  limit?: number; // defaults to 50
}

interface SyncResult {
  fetched: number;
  inserted: number;
  // Kept for wire/aggregate stability: classification now happens inside the
  // shared persist path (fire-and-forget), so this equals `inserted` — every
  // first-seen email is handed to the judge.
  classified: number;
  errors: number;
  // Step B2b: present (true) when the mailbox is held and nothing was persisted. The
  // caller must not count such a poll as a sync (lastSyncedAt).
  held?: true;
}

interface ImapEnvelopeAddress {
  address?: string | null;
  name?: string | null;
}
interface ImapEnvelope {
  from?: ImapEnvelopeAddress[] | null;
  to?: ImapEnvelopeAddress[] | null;
  cc?: ImapEnvelopeAddress[] | null;
  subject?: string | null;
  /** imapflow keeps the raw header text when the Date header does not parse. */
  date?: Date | string | null;
  messageId?: string | null;
}
interface ImapFetchMessage {
  uid: number;
  envelope?: ImapEnvelope | null;
  flags?: Set<string> | string[];
  bodyParts?: Map<string, Buffer>;
  /// The top-level headers asked for by imapHeaderFields (raw header lines): the two
  /// a MIME parser needs to decode BODY[TEXT] (imap-body.ts), and the List-Unsubscribe
  /// pair (imap-list-unsubscribe.ts).
  headers?: Buffer;
  source?: Buffer;
}

function textBodyOf(msg: ImapFetchMessage): Buffer | undefined {
  return msg.bodyParts?.get("text") ?? msg.bodyParts?.get("TEXT");
}

function formatAddress(addr: ImapEnvelopeAddress | undefined): string {
  if (!addr) return "";
  return formatMailbox(addr.name ?? "", addr.address ?? "");
}

type PersistCall = [
  email: Parameters<typeof persistGmailEmail>[1],
  options: NonNullable<Parameters<typeof persistGmailEmail>[2]>,
];

/**
 * Turn one fetched message into the arguments of the shared persist call. Used by
 * the poll and by the targeted re-sync after an undo, so both write a row the same
 * way. Pure: the poll runs it outside its per-message error handling, as it always
 * has. `decoded` is the decoded body (decodeImapBody: linear, never throws).
 * `withListUnsubscribe`: the List-Unsubscribe targets are persisted (absent from
 * the call otherwise; whether the header was there always is).
 */
function toPersistCall(
  args: SyncArgs,
  msg: ImapFetchMessage,
  decoded: ImapBody,
  attachments: RawEmailAttachment[],
  withListUnsubscribe: boolean,
): PersistCall {
  const bodyText = decoded.text;
  const env = msg.envelope ?? {};
  const from = formatAddress(env.from?.[0] ?? undefined);
  const to = formatAddress(env.to?.[0] ?? undefined);
  const cc =
    capStored((env.cc ?? []).map(formatAddress).filter(Boolean).join(", "), MAX_STORED_CC_LENGTH) ||
    null;
  const subject = envelopeSubject(env.subject);
  // An unparseable Date header is stored as the time the poll saw the message,
  // like a missing one: the raw text made the database write fail, so the
  // message was dropped on every poll.
  const receivedAt = envelopeDate(env.date) ?? new Date();
  const snippet = snippetFromBody(bodyText);
  const stableId = formatImapMessageId(args.provider.idPrefix, args.email, msg.uid);

  // Flags → Gmail-ish labels so existing classifier paths work.
  const flags = Array.isArray(msg.flags) ? msg.flags : [...(msg.flags ?? new Set<string>())];
  const labels: string[] = ["INBOX"];
  if (!flags.includes("\\Seen")) labels.push("UNREAD");
  if (flags.includes("\\Flagged")) labels.push("IMPORTANT");
  const isRead = flags.includes("\\Seen");
  const isStarred = flags.includes("\\Flagged");
  const listFields = listUnsubscribeFromImapHeaders(msg.headers);

  // Shared persist path (Phase 1): the same fetch→normalize→persist→judge pipeline
  // Gmail ingestion uses. We still co-opt gmailId as the canonical "external mail
  // provider id" (the idPrefix keeps the namespaces from colliding), and
  // persistGmailEmail owns dedup, fromAddress normalization, commitment mining, and
  // the fire-and-forget judge + attention mirror — including PUSH interrupts and
  // judge-health recording the old inline judge lacked.
  return [
    {
      gmailId: stableId,
      threadId: null,
      from,
      to,
      cc: cc ?? "",
      subject,
      snippet: snippet ?? "",
      body: capStored(bodyText, MAX_STORED_BODY_CHARS),
      // Sanitized on read like Gmail's (routes/email.ts renderableEmailHtmlFor).
      htmlBody: decoded.html,
      labels,
      isRead,
      isStarred,
      receivedAt,
      attachments,
      // Finds the message for its attachments after it leaves INBOX (attachment-bytes.ts).
      messageIdHeader: envelopeMessageId(env.messageId),
      ...(listFields ? { hasListHeader: listFields.hasListUnsubscribe } : {}),
      ...(withListUnsubscribe ? (listFields ?? {}) : {}),
    },
    {
      linkedInboxAccountId: args.linkedInboxAccountId ?? null,
      // Self-sent detection and commitment senderIsUser must compare against THIS
      // mailbox's address, not the primary Google account (same as email-sync's
      // linked fan-out passing linked.email).
      userEmail: args.email,
      // The poll re-touches its window every cycle, so rows stored as raw MIME
      // before decoding existed pick up the decoded text; unchanged bodies are
      // not rewritten. Only with the headers AND the TEXT part in hand: a FETCH
      // that lost either yields raw or empty text, which must not overwrite a
      // decoded body.
      refreshBody: Boolean(msg.headers?.length && textBodyOf(msg)?.length),
    },
  ];
}

/** Whether TEXT came back whole: a user-chosen host's slice may end mid-part. */
function bodyCompleteness(args: SyncArgs, msg: ImapFetchMessage): { complete: boolean } {
  if (args.provider.hostPolicy !== "user-supplied") return { complete: true };
  return { complete: (textBodyOf(msg)?.length ?? 0) < GENERIC_TEXT_FETCH_BYTES };
}

/** A single-part text message (no file name) cannot carry an attachment. */
function mayHaveAttachments(headers: Buffer | undefined): boolean {
  if (!headers?.length) return false;
  const fields = parseHeaderLines(headers.subarray(0, MAX_HEADER_BYTES).toString("latin1"));
  const { main, params } = parseParams(fields.get("content-type") ?? "text/plain");
  return !main.startsWith("text/") || [...params.keys()].some((key) => key.startsWith("name"));
}

/**
 * The message's attachments in Gmail's model, listed once per message: the walk,
 * the lookup and the extraction run only for a message this process has not
 * listed yet whose row is new or has no attachment rows (needsAttachmentScan),
 * so a message the poll reads again is not walked again. Never throws: null is a
 * failure; the message is persisted without attachments and a later poll retries.
 */
async function attachmentsOf(
  args: SyncArgs,
  msg: ImapFetchMessage,
  stableId: string,
): Promise<RawEmailAttachment[] | null> {
  if (!mayHaveAttachments(msg.headers)) return [];
  if (wasAttachmentScanned(args.userId, stableId)) return [];
  try {
    if (!(await needsAttachmentScan(args.userId, stableId))) {
      rememberAttachmentScan(args.userId, stableId);
      return [];
    }
    // A user-chosen host returns a slice of TEXT (generic-imap-bounds.ts), and a
    // server that sends more than it was asked for is held to the slice.
    const userHost = args.provider.hostPolicy === "user-supplied";
    const whole = textBodyOf(msg);
    const text = userHost ? whole?.subarray(0, GENERIC_TEXT_FETCH_BYTES) : whole;
    const complete = !userHost || (whole?.length ?? 0) < GENERIC_TEXT_FETCH_BYTES;
    const parts = collectImapAttachmentParts(msg.headers, text, { complete });
    // Remembered only when there is nothing to store: stored rows answer the lookup.
    if (parts.length === 0) rememberAttachmentScan(args.userId, stableId);
    return await untilBrokenOff(imapRawAttachments(parts));
  } catch (err) {
    endIfBrokenOff();
    // Not stableId: it embeds the mailbox address.
    logDbFailure("[imap] attachments skipped", err, {
      ids: { logScope: args.provider.logScope, uid: msg.uid },
    });
    return null;
  }
}

/**
 * One message whose body was not downloaded: its row already has it, so only the
 * flags and the envelope's backfills are written. A row deleted meanwhile stays gone.
 */
async function resyncListed(
  args: SyncArgs,
  msg: ImapFetchMessage,
  stored: StoredMail,
): Promise<void> {
  const listed = { uid: msg.uid, envelope: msg.envelope, flags: msg.flags };
  const [email, options] = toPersistCall(
    args,
    listed,
    decodeImapBody(undefined, undefined),
    [],
    false,
  );
  await resyncStoredEmail(args.userId, email, { ...options, stored });
}

/** One downloaded message, through the shared persist path. True when it is a new row. */
async function persistDownloaded(
  args: SyncArgs,
  msg: ImapFetchMessage,
  scope: BodyGateScope,
): Promise<boolean> {
  // Stable id-per-mailbox: the provider's idPrefix (`naver-imap:`, `icloud-imap:`)
  // keeps it from colliding with Gmail message ids, or another provider's UIDs, in
  // the same EmailMessage table.
  const stableId = formatImapMessageId(args.provider.idPrefix, args.email, msg.uid);
  const decoded = decodeImapBody(msg.headers, textBodyOf(msg), bodyCompleteness(args, msg));
  const attachments = await attachmentsOf(args, msg, stableId);
  const call = toPersistCall(args, msg, decoded, attachments ?? [], scope.withListUnsubscribe);
  let stored = false;
  try {
    const persisted = await persistGmailEmail(args.userId, ...call);
    stored = true;
    return persisted.isNew;
  } finally {
    const whole = Boolean(msg.headers?.length) && textBodyOf(msg) !== undefined;
    rememberBodyRead(scope, msg.uid, stored && whole && attachments !== null);
  }
}

/**
 * Sync the most-recent `limit` messages from the mailbox's INBOX.
 * Upsert each into EmailMessage (keyed on (userId, gmailId) — for IMAP
 * we synthesize a stable id from the IMAP UID), then classify via
 * poc-judge and mirror to AttentionItem.
 */
export async function syncImapInbox(args: SyncArgs): Promise<SyncResult> {
  const limit = args.limit ?? 50;
  const scope = args.provider.logScope;

  const result: SyncResult = { fetched: 0, inserted: 0, classified: 0, errors: 0 };

  const client = createImapClient({
    provider: args.provider,
    host: args.host,
    email: args.email,
    password: args.password,
    socketTimeout: 30_000,
    accountId: args.linkedInboxAccountId,
  });

  // This session only reads: a stop may close it, and the next poll lists the window again.
  const stop = openCallSignal();
  const endSession = () => client.close();
  stop?.addEventListener("abort", endSession, { once: true });

  try {
    endIfStopping();
    await untilBrokenOff(client.connect());
    const lock = await untilBrokenOff(client.getMailboxLock("INBOX"));
    try {
      if (args.linkedInboxAccountId) {
        // Steps B2 and B2b, imap-poll-guards.ts: record the INBOX UIDVALIDITY, or,
        // when the server renumbered the mailbox, hold it and repair a confirmed reset.
        const gate = await reconcileInboxValidity({
          provider: args.provider,
          userId: args.userId,
          email: args.email,
          linkedInboxAccountId: args.linkedInboxAccountId,
          stored: args.inboxUidValidity,
          pending: args.inboxUidValidityPending,
          pendingAt: args.inboxUidValidityPendingAt,
          resetAt: args.inboxUidValidityResetAt,
          live: liveUidValidity(client.mailbox),
        });
        // A held mailbox persists nothing: under the old stored value a new message
        // that reuses an old UID would be deduped into the stale row.
        if (gate === "hold") return { ...result, held: true };
      }
      const status = await untilBrokenOff(client.status("INBOX", { messages: true }));
      const totalMessages = status.messages ?? 0;
      if (totalMessages === 0) {
        return result;
      }
      const from = Math.max(1, totalMessages - limit + 1);
      const range = `${from}:${totalMessages}`;
      const bodies: BodyGateScope = {
        userId: args.userId,
        idPrefix: args.provider.idPrefix,
        email: args.email,
        uidValidity: liveUidValidity(client.mailbox),
        // Once per poll: a flip mid-window would mix rows with and without the headers.
        withListUnsubscribe: listUnsubscribeAllOpenTo(args.userId),
      };

      const persistOne = async (uid: number, persist: () => Promise<boolean>): Promise<void> => {
        endIfStopping();
        try {
          // `isNew` from the persist result replaces the old "created in the
          // last 60s" heuristic: a slow tick can no longer double-judge, and
          // re-touched rows are never re-judged or resurrected in the attention
          // mirror.
          if (await persist()) {
            result.inserted += 1;
            result.classified += 1;
          }
        } catch (err) {
          if (isBackgroundStopped(err)) throw err;
          result.errors += 1;
          // console first: captureError is a no-op without a Sentry DSN, so in
          // dev/self-host a persist failure would drop this email from triage
          // with no trace.
          // Not stableId, in the line or in Sentry: it embeds the mailbox address.
          // The account row and the UID name the message as well.
          const linkedInboxAccountId = args.linkedInboxAccountId ?? null;
          logDbFailure("[imap] persist failed", err, {
            ids: { logScope: scope, userId: args.userId, linkedInboxAccountId, uid },
          });
          captureDbFailure("[imap] persist failed", err, {
            tags: { scope: `${scope}.upsert` },
            extra: { userId: args.userId, linkedInboxAccountId, uid },
          });
        }
      };

      // First the window without bodies. IMAP FETCH returns an async iterable, and no
      // other command may run inside it, so the (small) listing is collected.
      const listed: ImapFetchMessage[] = [];
      for await (const raw of client.fetch(
        range,
        { envelope: true, flags: true },
        { uid: false },
      )) {
        listed.push(raw as ImapFetchMessage);
        result.fetched += 1;
        // A user-supplied host must not yield more than the window it was asked for.
        if (fetchCapReached(args.provider, result.fetched, limit)) break;
      }
      const { download, flagsOnly } = await splitWindow(
        bodies,
        listed.map((msg) => msg.uid),
      );

      // Read and star changes first, while the listed flags are fresh.
      for (const msg of listed) {
        const stored = flagsOnly.get(msg.uid);
        if (!stored) continue;
        await persistOne(msg.uid, async () => {
          await resyncListed(args, msg, stored);
          return false;
        });
      }

      if (download.size > 0) {
        let received = 0;
        for await (const raw of client.fetch(
          [...download].join(","),
          {
            envelope: true,
            flags: true,
            // Whole TEXT for a fixed host; a bounded slice for a user-supplied one.
            bodyParts: [textBodyPart(args.provider)],
            headers: imapHeaderFields(),
          },
          { uid: true },
        )) {
          const msg = raw as ImapFetchMessage;
          received += 1;
          if (download.has(msg.uid)) {
            await persistOne(msg.uid, () => persistDownloaded(args, msg, bodies));
          }
          if (fetchCapReached(args.provider, received, download.size)) break;
        }
      }
      if (args.linkedInboxAccountId) {
        // A message Klorn moved out while this window was being persisted must not
        // stay behind as a row (step B2). Never reached while the mailbox is held, and
        // moves recorded before the last repair are ignored: their ids are old numbers.
        await removeRecentlyMovedRows({
          userId: args.userId,
          linkedInboxAccountId: args.linkedInboxAccountId,
          provider: args.provider,
          notBefore: args.inboxUidValidityResetAt ?? null,
        });
      }
    } finally {
      lock.release();
    }
  } catch (err) {
    // Closed for a stop, not by the server.
    if (isBackgroundStopped(err) || stop?.aborted) throw new BackgroundStoppedError();
    result.errors += 1;
    const userHost = args.provider.hostPolicy === "user-supplied";
    // console first — captureError is silent without a Sentry DSN (self-host/dev).
    // Facts only: a server's reply text can quote a mailbox, a message or an address.
    logDbFailure("[imap] sync failed", err, { ids: { logScope: scope, userId: args.userId } });
    // A generic poll is reported once per account and failure kind by the fan-out
    // (imap-accounts.ts), not on every tick from here.
    if (!userHost) {
      captureDbFailure("[imap] sync failed", err, {
        tags: { scope: `${scope}.sync` },
        extra: { userId: args.userId },
      });
    }
    throw err;
  } finally {
    // Every exit path closes the session: the empty-mailbox early return, a
    // failed connect or fetch, and success. Without this a failed poll left
    // its socket to imapflow's 5-minute inactivity timeout.
    stop?.removeEventListener("abort", endSession);
    // A slow server's goodbye holds no stop up.
    if (stop?.aborted) client.close();
    else await endImapSession(client);
  }

  return result;
}

interface SyncMessageArgs {
  provider: ImapProviderConfig;
  userId: string;
  email: string;
  password: string; // plaintext (decrypted by caller)
  host: string;
  linkedInboxAccountId: string;
  uid: number;
}

/**
 * Ingest ONE message of the INBOX by UID, through the same persist path as the
 * poll. Used after an undo (step B2): the restored message has a NEW UID, so the
 * route needs its row immediately, under the id the next poll will also use.
 * Resolves with the row id, or null when the UID is not in INBOX. Errors propagate.
 */
export async function syncImapMessage(args: SyncMessageArgs): Promise<{ emailId: string } | null> {
  const client = createImapClient({
    provider: args.provider,
    host: args.host,
    email: args.email,
    password: args.password,
    socketTimeout: 30_000,
    accountId: args.linkedInboxAccountId,
  });
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const withListUnsubscribe = listUnsubscribeAllOpenTo(args.userId);
      for await (const raw of client.fetch(
        String(args.uid),
        // The same slice as the poll (whole TEXT for a fixed host): an undo must be able to
        // restore a message larger than the literal cap too.
        {
          envelope: true,
          flags: true,
          bodyParts: [textBodyPart(args.provider)],
          headers: imapHeaderFields(),
        },
        { uid: true },
      )) {
        const msg = raw as ImapFetchMessage;
        const stableId = formatImapMessageId(args.provider.idPrefix, args.email, msg.uid);
        const attachments = await attachmentsOf(args, msg, stableId);
        const decoded = decodeImapBody(msg.headers, textBodyOf(msg), bodyCompleteness(args, msg));
        const persistCall = toPersistCall(
          args,
          msg,
          decoded,
          attachments ?? [],
          withListUnsubscribe,
        );
        const persisted = await persistGmailEmail(args.userId, ...persistCall);
        return { emailId: persisted.emailId };
      }
      return null;
    } finally {
      lock.release();
    }
  } finally {
    await endImapSession(client);
  }
}
