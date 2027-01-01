/**
 * What the user was asked to do, with its deadline, into the Commitment ledger
 * (DUE_DIGEST, deadline plan decision 4).
 *
 * Why the ledger had almost no USER rows with a due date (production
 * 2026-12-16: OPEN USER 4, none dated, against OPEN COUNTERPARTY 171): the
 * rule extractor (commitment-extractor.ts) only reads PROMISE wording ("I'll
 * send…", "보내드릴게요"), and a received mail is written by its sender, so
 * every first-person promise in it is the sender's (commitment-ingestion.ts
 * ownerForCandidate turns USER into COUNTERPARTY). A request TO the user
 * ("please send the deck by Friday", "금요일까지 회신 부탁드립니다") matches no
 * rule at all, and the user's own replies are never mined (only received mail
 * reaches the ingestion). So the ledger fills with what others promise, and
 * what the user owes never arrives.
 *
 * The v3 facts extractor already reads exactly that: `asks[]`, the requests a
 * mail makes of the user, each with an absolute `due` and a verbatim quote
 * (judge/v3/facts-schema.ts), and it runs on every new mail
 * (V3_FACTS_ALL_MAIL). This sweep turns each dated ask into an OPEN USER
 * commitment anchored on its mail (sourceId = the mail, threadId = its
 * thread, so the account is the mail's), or, when the mail already has a
 * ledger row the user owes, links the deadline to that row instead.
 *
 * Rows are suggestions (confidence below the 0.7 confirmation line,
 * commitment-confirmation.ts): they never interrupt one by one. The daily
 * due-soon bundle (due-digest.ts) is their one phone alert.
 *
 * Idempotent: one dedupKey per (mail, ask), checked before any write, so a row
 * the user closed is never re-created. Bounded: the last ASK_LOOKBACK_DAYS of
 * facts, at most FACTS_READ_LIMIT rows a pass, a few queries, all by userId.
 * After the first pass only mail that changed since the last one is read; once
 * a day all of it again.
 */

import { createHash } from "node:crypto";
import { type CommitmentKind, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { toLiveTier } from "../judge/tiers.js";
import { usableDueString } from "../judge/v3/due-source.js";
import {
  ASK_KINDS,
  cleanText,
  MAX_EVIDENCE_CHARS,
  MAX_OBJECT_CHARS,
} from "../judge/v3/facts-schema.js";
import { mailFacts } from "../judge/v3/mail-facts.js";
import { updatedAtVersion } from "../kept-rows.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { senderEmail } from "../notify/notification-format.js";
import { sweepPasses } from "../sweep-pass.js";
import { findDuePhrase } from "./commitment-due.js";
import { updateCommitment, upsertCommitment } from "./commitments.js";
import { dueDigestOpenTo } from "./due-digest-flag.js";

/** Facts read back per pass: the asks of the last two weeks. */
export const ASK_LOOKBACK_DAYS = 14;
const FACTS_READ_LIMIT = 300;
/** Asks taken from one mail: a mail with more is a form or a newsletter. */
export const MAX_ASKS_PER_MAIL = 3;
/**
 * Below the 0.7 confirmation line (a suggestion, never a one-by-one ring) and
 * below the mirror's 0.5 surface line (judge/attention-mirror.ts): the mail
 * already has its own card in the lanes, so the row stays SILENT there and
 * shows in Today's "Due soon" group and the morning bundle only.
 */
export const ASK_COMMITMENT_CONFIDENCE = 0.45;
export const ASK_DEDUP_PREFIX = "ask:";
const TITLE_MAX = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * An ask already this far past its deadline when Klorn first read the mail
 * makes no row: the user could not have met it, and it would open as overdue.
 */
export const ASK_LATE_READ_MAX_MS = DAY_MS;
const HASH_LEN = 16;

/** Lanes whose asks are the user's to meet (as judge/v3/due-source.ts DUE_LANES). */
const ASK_LANES = new Set(["QUEUE", "PUSH"]);
/** A mail the user closed or dismissed in Klorn: its asks are handled. */
const HANDLED_ITEM_STATUSES = new Set(["RESOLVED", "DISMISSED"]);
/** "attend" is a meeting: the calendar holds it, not the ledger. */
const LEDGER_ASK_KINDS = new Set<string>(ASK_KINDS.filter((k) => k !== "attend"));

const KIND_FOR_ASK: Record<string, CommitmentKind> = {
  reply: "FOLLOW_UP",
  decide: "DECISION",
  review: "REVIEW",
  pay: "DELIVERABLE",
  provide: "DELIVERABLE",
};

export interface AskMail {
  emailId: string;
  threadId: string | null;
  /** The raw From header. */
  from: string;
  subject: string | null;
  labels: readonly string[];
}

export interface AskSource {
  mail: AskMail;
  /** Stored AttentionFacts.facts (read leniently, any version). */
  facts: unknown;
  /** The mail's lane: its AttentionItem's, else the facts row's frozen v2 lane. */
  tier: string | null;
  /** The mail's AttentionItem status, when it has one. */
  itemStatus: string | null;
  /** The v3 policy's own deadline (AttentionItem.v3Due), when written. */
  v3Due: Date | null;
  /** When Klorn read the mail (AttentionFacts.extractedAt). */
  readAt: Date;
}

export interface AskDraft {
  dedupKey: string;
  title: string;
  kind: CommitmentKind;
  dueAt: Date;
  dueText: string | null;
  evidence: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function hashText(value: string): string {
  return createHash("sha256")
    .update(value.toLowerCase().replace(/\s+/g, " ").trim())
    .digest("hex")
    .slice(0, HASH_LEN);
}

function compact(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

export function askDedupKey(emailId: string, kind: string, object: string): string {
  return `${ASK_DEDUP_PREFIX}${emailId}:${hashText(`${kind}\n${object}`)}`;
}

/** Whether a deadline had passed by more than ASK_LATE_READ_MAX_MS at `readAt`. */
export function pastDueWhenRead(dueAt: Date, readAt: Date): boolean {
  return readAt.getTime() - dueAt.getTime() > ASK_LATE_READ_MAX_MS;
}

/** A sign-in or verification code mail: its "enter this code by…" is not something owed. */
function isCodeMail(facts: unknown): boolean {
  return isRecord(facts) && isRecord(facts.transaction) && facts.transaction.kind === "code";
}

/** Whether the mail is one the user has to act on at all. */
function mailIsTheUsersToActOn(source: AskSource, userAddresses: ReadonlySet<string>): boolean {
  if (!ASK_LANES.has(toLiveTier(source.tier))) return false;
  if (source.itemStatus && HANDLED_ITEM_STATUSES.has(source.itemStatus)) return false;
  if (source.mail.labels.includes("SENT")) return false;
  if (userAddresses.has(extractEmailAddress(source.mail.from))) return false;
  if (isCodeMail(source.facts)) return false;
  return !(isRecord(source.facts) && source.facts.addressedTo === "bulk");
}

interface EligibleAsk {
  kind: string;
  object: string;
  due: Date | null;
  evidence: string | null;
}

/** The stored asks the ledger takes, read leniently: a kind it keeps and a non-empty object. */
function eligibleAsks(facts: unknown): EligibleAsk[] {
  const asks = isRecord(facts) && Array.isArray(facts.asks) ? facts.asks : [];
  const out: EligibleAsk[] = [];
  for (const ask of asks) {
    if (!isRecord(ask) || typeof ask.kind !== "string" || !LEDGER_ASK_KINDS.has(ask.kind)) continue;
    const object = cleanText(ask.object, MAX_OBJECT_CHARS);
    if (!object) continue;
    out.push({
      kind: ask.kind,
      object,
      due: usableDueString(ask.due) ? new Date(ask.due) : null,
      // Attacker-authored (it quotes the mail): cleaned again on read, as due-source.ts.
      // `dueQuote`: the words a due from the deadline question was read from.
      evidence: cleanText(ask.dueQuote ?? ask.evidence, MAX_EVIDENCE_CHARS) || null,
    });
  }
  return out;
}

/**
 * The ledger rows one mail's asks make, pure. None when the mail is not the
 * user's to act on: another lane than QUEUE / PUSH, handled in Klorn already,
 * written by the user, sent to a list, a sign-in code, or with no ask that has a
 * deadline. A deadline long past when the mail was read makes no row. An ask
 * without its own due takes the v3 policy's deadline (v3Due) only when no
 * ask has one; at most MAX_ASKS_PER_MAIL, earliest due first.
 */
export function askCommitmentDrafts(
  source: AskSource,
  userAddresses: ReadonlySet<string>,
): AskDraft[] {
  if (!mailIsTheUsersToActOn(source, userAddresses)) return [];
  const eligible = eligibleAsks(source.facts);
  const dated = eligible.filter((a) => a.due !== null);
  let chosen = dated;
  if (dated.length === 0 && source.v3Due && eligible.length > 0) {
    chosen = [{ ...eligible[0], due: source.v3Due }];
  }
  return chosen
    .filter((a) => !pastDueWhenRead(a.due as Date, source.readAt))
    .sort((a, b) => (a.due as Date).getTime() - (b.due as Date).getTime())
    .slice(0, MAX_ASKS_PER_MAIL)
    .map((a) => ({
      dedupKey: askDedupKey(source.mail.emailId, a.kind, a.object),
      title: compact(a.object, TITLE_MAX),
      kind: KIND_FOR_ASK[a.kind] ?? "DELIVERABLE",
      dueAt: a.due as Date,
      // The wording the deadline was read from ("by Friday"), when the quote has it.
      dueText: a.evidence ? findDuePhrase(a.evidence) : null,
      evidence: a.evidence,
    }));
}

const SYNC_COOLDOWN_MS = 5 * 60_000;
const SYNC_TRACKED_USERS_MAX = 10_000;
const lastSyncAt = new Map<string, number>();
/** A pass over every recent mail, also those nothing changed for. */
const FULL_PASS_MS = DAY_MS;
/** Rows written while the last pass ran, or by a server whose clock is a little behind. */
const PASS_OVERLAP_MS = 10 * 60_000;
/** Raise the number when a mail nobody touched would now give other rows. */
const passes = sweepPasses("ask-commitments:1");

/** Test seam: the cooldown and the kept passes are module state. */
export function resetAskSyncThrottleForTests(): void {
  lastSyncAt.clear();
  passes.forgetForTests();
}

/** syncAskCommitments at most once per user per cooldown; 0 when throttled or off. */
export function maybeSyncAskCommitments(userId: string, now = new Date()): Promise<number> {
  if (!dueDigestOpenTo(userId)) return Promise.resolve(0);
  const last = lastSyncAt.get(userId);
  if (last !== undefined && now.getTime() - last < SYNC_COOLDOWN_MS) return Promise.resolve(0);
  if (lastSyncAt.size >= SYNC_TRACKED_USERS_MAX) lastSyncAt.clear();
  lastSyncAt.set(userId, now.getTime());
  return syncAskCommitments(userId, now);
}

async function userAddressSet(userId: string): Promise<Set<string>> {
  const [user, linked] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.linkedInboxAccount.findMany({ where: { userId }, select: { email: true } }),
  ]);
  return new Set(
    [user?.email, ...linked.map((l) => l.email)]
      .filter((a): a is string => typeof a === "string" && a.includes("@"))
      .map((a) => extractEmailAddress(a)),
  );
}

interface MailDrafts {
  mail: { id: string; threadId: string | null; from: string; subject: string | null };
  drafts: AskDraft[];
}

const utc = (at: Date) => Prisma.sql`(${at}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * Facts of mail with a fact, item or mail row written since `since`. The columns
 * hold UTC without a zone; a bare `::timestamp` would turn the instant into the
 * session's time zone.
 */
export const changedFactRefs = (userId: string, extractedSince: Date, since: Date): Prisma.Sql =>
  Prisma.sql`
    SELECT f."sourceId", f."updatedAt"
    FROM "AttentionFacts" f
    LEFT JOIN "AttentionItem" i
      ON i."userId" = f."userId" AND i."source" = f."source" AND i."sourceId" = f."sourceId"
    LEFT JOIN "EmailMessage" e ON e."id" = f."sourceId" AND e."userId" = f."userId"
    WHERE f."userId" = ${userId}
      AND f."source" = 'EMAIL'
      AND f."factsSource" = 'llm'
      AND f."extractedAt" >= ${utc(extractedSince)}
      AND (f."updatedAt" >= ${utc(since)}
        OR i."updatedAt" >= ${utc(since)}
        OR e."updatedAt" >= ${utc(since)})
    ORDER BY f."extractedAt" DESC
    LIMIT ${FACTS_READ_LIMIT}`;

/**
 * The facts of recent mail a pass looks at. With `since`, only mail whose facts,
 * item (lane, status) or row was written since then: for the others the last pass
 * has already put in the ledger what there was, and its rows are never made twice.
 */
async function factRefs(
  userId: string,
  now: Date,
  since: Date | undefined,
): Promise<{ sourceId: string; updatedAt: Date }[]> {
  const extractedSince = new Date(now.getTime() - ASK_LOOKBACK_DAYS * DAY_MS);
  if (since) {
    return prisma.$queryRaw<{ sourceId: string; updatedAt: Date }[]>(
      changedFactRefs(userId, extractedSince, since),
    );
  }
  return prisma.attentionFacts.findMany({
    where: {
      userId,
      source: "EMAIL",
      factsSource: "llm",
      extractedAt: { gte: extractedSince },
    },
    select: { sourceId: true, updatedAt: true },
    orderBy: { extractedAt: "desc" },
    take: FACTS_READ_LIMIT,
  });
}

/** Each mail a pass looks at that has asks, and the rows its asks would make. */
async function loadAskDrafts(
  userId: string,
  now: Date,
  since: Date | undefined,
): Promise<Map<string, MailDrafts>> {
  const refs = await factRefs(userId, now, since);
  const facts = await mailFacts.readAt(
    userId,
    refs.map((ref) => ({ key: ref.sourceId, version: updatedAtVersion(ref) })),
  );
  const withAsks = refs
    .flatMap(({ sourceId }) => facts.get(sourceId) ?? [])
    .filter((row) => eligibleAsks(row.facts).length > 0);
  const out = new Map<string, MailDrafts>();
  if (withAsks.length === 0) return out;
  const emailIds = withAsks.map((r) => r.sourceId);
  const [mails, items, addresses] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { userId, id: { in: emailIds } },
      select: { id: true, threadId: true, from: true, subject: true, labels: true },
    }),
    prisma.attentionItem.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: emailIds } },
      select: { sourceId: true, tier: true, status: true, v3Due: true },
    }),
    userAddressSet(userId),
  ]);
  const mailById = new Map(mails.map((m) => [m.id, m]));
  const itemById = new Map(items.map((i) => [i.sourceId, i]));
  for (const row of withAsks) {
    const mail = mailById.get(row.sourceId);
    if (!mail) continue; // the mail is gone: nothing to anchor on
    const item = itemById.get(row.sourceId);
    const drafts = askCommitmentDrafts(
      {
        mail: { ...mail, emailId: mail.id },
        facts: row.facts,
        tier: item?.tier ?? row.v2Tier,
        itemStatus: item?.status ?? null,
        v3Due: item?.v3Due ?? null,
        readAt: row.extractedAt,
      },
      addresses,
    );
    if (drafts.length > 0) out.set(mail.id, { mail, drafts });
  }
  return out;
}

interface LedgerState {
  /** dedupKeys already in the ledger, whatever their status. */
  taken: Set<string>;
  /** Per mail, the first row the user owes that another path read from it. */
  linkedByMail: Map<string, { id: string; status: string; dueAt: Date | null }>;
}

async function loadLedgerState(
  userId: string,
  drafts: ReadonlyMap<string, MailDrafts>,
): Promise<LedgerState> {
  const [existingKeys, ledgerRows] = await Promise.all([
    prisma.commitment.findMany({
      where: {
        userId,
        dedupKey: { in: [...drafts.values()].flatMap((d) => d.drafts.map((x) => x.dedupKey)) },
      },
      select: { dedupKey: true },
    }),
    // Rows the user owes that other paths read from the same mail (a promise
    // in a mail the user sent themselves, a row made by hand on it): the ask
    // links to them instead of adding a second row.
    prisma.commitment.findMany({
      where: {
        userId,
        sourceType: "EMAIL",
        sourceId: { in: [...drafts.keys()] },
        owner: "USER",
        NOT: { dedupKey: { startsWith: ASK_DEDUP_PREFIX } },
      },
      select: { id: true, sourceId: true, status: true, dueAt: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const linkedByMail = new Map<string, { id: string; status: string; dueAt: Date | null }>();
  for (const row of ledgerRows) {
    if (row.sourceId && !linkedByMail.has(row.sourceId)) linkedByMail.set(row.sourceId, row);
  }
  return {
    taken: new Set(existingKeys.flatMap((r) => (r.dedupKey ? [r.dedupKey] : []))),
    linkedByMail,
  };
}

/** One mail's asks into the ledger: linked to its existing row, or new rows. Returns rows written. */
async function writeMailAsks(
  userId: string,
  entry: MailDrafts,
  state: LedgerState,
): Promise<number> {
  const { mail, drafts } = entry;
  const linked = state.linkedByMail.get(mail.id);
  if (linked) {
    if (linked.status !== "OPEN" || linked.dueAt !== null) return 0;
    const [first] = drafts;
    await updateCommitment(linked.id, userId, { dueAt: first.dueAt, dueText: first.dueText });
    return 1;
  }
  let written = 0;
  for (const draft of drafts) {
    if (state.taken.has(draft.dedupKey)) continue;
    await upsertCommitment(userId, {
      title: draft.title,
      description: mail.subject ? compact(mail.subject, 180) : null,
      kind: draft.kind,
      owner: "USER",
      // The words are the sender's: they asked, the user owes.
      madeBy: "COUNTERPARTY",
      counterpartyName: senderName(mail.from),
      counterpartyEmail: senderEmail(mail.from) || null,
      dueAt: draft.dueAt,
      dueText: draft.dueText,
      sourceType: "EMAIL",
      sourceId: mail.id,
      threadId: mail.threadId,
      evidenceText: draft.evidence,
      confidence: ASK_COMMITMENT_CONFIDENCE,
      dedupKey: draft.dedupKey,
    });
    written++;
  }
  return written;
}

/**
 * The dated asks of the user's recent mail into the ledger. Returns how many
 * rows it created or linked. Off for the user: nothing, no query. Throws on a
 * database failure (the callers report it).
 */
export async function syncAskCommitments(userId: string, now = new Date()): Promise<number> {
  if (!dueDigestOpenTo(userId)) return 0;
  const startedAt = Date.now();
  const last = await passes.last(userId);
  const full = !last || startedAt - last.fullAt >= FULL_PASS_MS;
  const written = await writeAsks(
    userId,
    await loadAskDrafts(userId, now, full ? undefined : new Date(last.startedAt - PASS_OVERLAP_MS)),
  );
  // Only after it is written: a pass that failed is done again, from where it began.
  await passes.note(userId, { startedAt, fullAt: full ? startedAt : last.fullAt });
  return written;
}

async function writeAsks(userId: string, drafts: ReadonlyMap<string, MailDrafts>): Promise<number> {
  if (drafts.size === 0) return 0;
  const state = await loadLedgerState(userId, drafts);
  let written = 0;
  for (const entry of drafts.values()) {
    endIfStopping();
    written += await writeMailAsks(userId, entry, state);
  }
  return written;
}

/** The display name of a From header, or null when it has none. */
function senderName(from: string): string | null {
  const name = from
    .replace(/<[^>]*>/g, "")
    .replace(/"/g, "")
    .trim();
  if (!name || name === senderEmail(from)) return null;
  return compact(name, 80);
}
