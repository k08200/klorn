/**
 * The deadline of a mail (DUE_HORIZON, deadline plan stage SB). Production
 * has no AttentionItem.v3Due (it is only written under JUDGE_V3_POLICY), so
 * the deadline is read from three places, first one wins:
 *  1. "decision": AttentionItem.v3Due, the v3 policy's own deadline;
 *  2. "ask": the earliest asks[].due the facts extractor read from the mail
 *     (AttentionFacts, verbatim evidence checked on write), with its quote;
 *  3. "commitment": the earliest dueAt of an OPEN Commitment the user owes in
 *     the same thread AND account (Gmail thread ids are per account, as in
 *     pim/commitment-completion.ts). A promise the counterparty owes is theirs
 *     to keep, so it puts no deadline on the user's row.
 * Only QUEUE and PUSH mail read 2 and 3: a deadline in a newsletter or a
 * receipt is not the user's to meet. The ledger stays the one record of what
 * is owed — this file only reads it; completion (stage SC) writes it.
 *
 * The same rule exists twice: dueInputsFor + resolveDue for the wire, and
 * dueAtSql for the QUEUE sort (v3-due-sort-pg.test.ts pins them together).
 * Read-only, and the flag is OFF by default: while it is off nothing here runs.
 */

import type { DueSource } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { featureOpenTo } from "../../config.js";
import { prisma } from "../../db.js";
import { keptAnswer, questionKey, rowsVersion } from "../../kept-answers.js";
import { captureDbFailure } from "../../report-db-failure.js";
import { DEFAULT_TIME_ZONE, normalizeTimeZone } from "../../time-zone.js";
import { toLiveTier } from "../tiers.js";
import { cleanText, isAbsoluteIsoDateTime, MAX_EVIDENCE_CHARS } from "./facts-schema.js";
import { mailFacts } from "./mail-facts.js";

export const DUE_HORIZON_FLAG = "DUE_HORIZON";

/** DUE_HORIZON on for this user ("true", or "cohort" with the user in ROLLOUT_COHORT_USER_IDS). */
export function isDueHorizonOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [DUE_HORIZON_FLAG]);
}

/** A deadline candidate: when, and the mail's words it was read from. */
export interface DueCandidate {
  at: Date;
  evidence: string | null;
}

/** The fallback sources for one mail (the decision's v3Due rides the item row). */
export interface DueInputs {
  ask: DueCandidate | null;
  commitment: DueCandidate | null;
}

export interface ResolvedDue extends DueCandidate {
  source: DueSource;
}

export const NO_DUE_INPUTS: DueInputs = { ask: null, commitment: null };

/** Lanes whose mail may take a deadline from its asks or the ledger. */
const DUE_LANES = new Set(["QUEUE", "PUSH"]);

/**
 * The deadline, first source wins. `tier` is the stored lane (null for mail
 * the judge has not reached, which reads as QUEUE like everywhere else).
 */
export function resolveDue(
  decision: DueCandidate | null,
  tier: string | null,
  inputs: DueInputs,
): ResolvedDue | null {
  if (decision) return { ...decision, source: "decision" };
  if (!DUE_LANES.has(toLiveTier(tier))) return null;
  if (inputs.ask) return { ...inputs.ask, source: "ask" };
  if (inputs.commitment) return { ...inputs.commitment, source: "commitment" };
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A stored asks[].due the SQL sort can read too: an absolute ISO date-time
 * (facts-schema.ts, the write side's own check) in years 0001–9999 (Postgres
 * has no year 0).
 */
export function usableDueString(v: unknown): v is string {
  return isAbsoluteIsoDateTime(v) && !v.startsWith("0000");
}

/**
 * The earliest asks[].due in stored facts, with that ask's quote. Reads the
 * stored JSON leniently (any row, any facts version), exactly as dueAtSql
 * does; a due it cannot read is skipped, never guessed. Ties keep the first ask.
 */
export function earliestAskDue(facts: unknown): DueCandidate | null {
  const asks = isRecord(facts) && Array.isArray(facts.asks) ? facts.asks : [];
  let best: DueCandidate | null = null;
  for (const ask of asks) {
    if (!isRecord(ask) || !usableDueString(ask.due)) continue;
    const at = new Date(ask.due);
    if (best && at.getTime() >= best.at.getTime()) continue;
    // Attacker-authored (it quotes the mail): cleaned again on read.
    best = { at, evidence: cleanText(ask.dueQuote ?? ask.evidence, MAX_EVIDENCE_CHARS) || null };
  }
  return best;
}

interface CommitmentDueRow {
  threadId: string | null;
  dueAt: Date | null;
  evidenceText: string | null;
  dueText: string | null;
  sourceId: string | null;
}

/** The earliest open commitment due per "account:thread", from rows already scoped to the user. */
export function earliestCommitmentDueByThread(
  rows: readonly CommitmentDueRow[],
  inboxOfSource: ReadonlyMap<string, string | null>,
): Map<string, DueCandidate> {
  const out = new Map<string, DueCandidate>();
  for (const row of rows) {
    if (!row.threadId || !row.dueAt || !row.sourceId || !inboxOfSource.has(row.sourceId)) continue;
    const key = threadKey(inboxOfSource.get(row.sourceId) ?? null, row.threadId);
    const prev = out.get(key);
    if (prev && prev.at.getTime() <= row.dueAt.getTime()) continue;
    const evidence =
      cleanText(row.evidenceText, MAX_EVIDENCE_CHARS) || cleanText(row.dueText, MAX_EVIDENCE_CHARS);
    out.set(key, { at: row.dueAt, evidence: evidence || null });
  }
  return out;
}

const threadKey = (linkedInboxAccountId: string | null, threadId: string) =>
  `${linkedInboxAccountId ?? ""}:${threadId}`;

/** Owners whose promise is the user's to keep (everyone but the counterparty). */
const USER_OWED = ["USER", "TEAM", "UNKNOWN"] as const;
/** Bound on ledger rows read per page (a page is at most a few hundred mails). */
const COMMITMENT_READ_LIMIT = 2000;

export interface DueInputsResult {
  byEmail: Map<string, DueInputs>;
  /** The user's zone for dueBucket (AutomationConfig.timezone; Asia/Seoul when unset or invalid). */
  timeZone: string;
}

interface DueRows {
  entries: [emailId: string, DueInputs][];
  timeZone: string;
}

/** Everything the due sources of these mails are made of. */
function dueVersions(userId: string, ids: readonly string[]): Prisma.Sql[] {
  const wanted = Prisma.sql`ANY(${[...ids]}::text[])`;
  const mail = [Prisma.sql`e."id"`, Prisma.sql`e."threadId"`, Prisma.sql`e."linkedInboxAccountId"`];
  return [
    rowsVersion(
      Prisma.sql`"EmailMessage" e WHERE e."userId" = ${userId} AND e."id" = ${wanted}`,
      mail,
    ),
    rowsVersion(
      Prisma.sql`"AttentionFacts" f
        WHERE f."userId" = ${userId} AND f."source" = 'EMAIL' AND f."sourceId" = ${wanted}`,
      [Prisma.sql`f."id"`, Prisma.sql`f."updatedAt"`],
    ),
    // Open ones of any thread: a promise that closes or goes changes it too.
    rowsVersion(
      Prisma.sql`"Commitment" c LEFT JOIN "EmailMessage" e
        ON e."id" = c."sourceId" AND e."userId" = ${userId}
        WHERE c."userId" = ${userId} AND c."status" = 'OPEN' AND c."sourceType" = 'EMAIL'`,
      [Prisma.sql`c."id"`, Prisma.sql`c."updatedAt"`, ...mail],
    ),
    Prisma.sql`SELECT "timezone" FROM "AutomationConfig" WHERE "userId" = ${userId}`,
  ];
}

/**
 * The fallback due sources for a page of the user's mail, in at most five
 * small queries, all scoped by userId, and none while nothing in them changed:
 * an open list asks for the same page every minute (kept-answers.ts). Fail-soft like the lane chips: a failed
 * read shows no deadline (and reports it); it never fails the list.
 */
export async function dueInputsFor(
  userId: string,
  emailIds: readonly string[],
): Promise<DueInputsResult> {
  const empty: DueInputsResult = { byEmail: new Map(), timeZone: DEFAULT_TIME_ZONE };
  if (emailIds.length === 0) return empty;
  const ids = [...new Set(emailIds)];
  try {
    const { entries, timeZone } = await keptAnswer<DueRows>({
      userId,
      name: `due-inputs:${questionKey(ids)}`,
      versions: dueVersions(userId, ids),
      load: async () => ({ whole: true, answer: await readDueInputs(userId, ids) }),
    });
    return { byEmail: new Map(entries), timeZone };
  } catch (err) {
    captureDbFailure("[judge-v3] due inputs read failed", err, {
      tags: { scope: "judge-v3-due-inputs" },
      extra: { userId },
    });
    return empty;
  }
}

async function readDueInputs(userId: string, ids: string[]): Promise<DueRows> {
  const [config, facts, mails] = await Promise.all([
    prisma.automationConfig.findUnique({ where: { userId }, select: { timezone: true } }),
    mailFacts.read(userId, ids),
    prisma.emailMessage.findMany({
      where: { userId, id: { in: ids } },
      select: { id: true, threadId: true, linkedInboxAccountId: true },
    }),
  ]);
  const threadIds = [...new Set(mails.flatMap((m) => (m.threadId ? [m.threadId] : [])))];
  const commitments =
    threadIds.length === 0
      ? []
      : await prisma.commitment.findMany({
          where: {
            userId,
            status: "OPEN",
            sourceType: "EMAIL",
            owner: { in: [...USER_OWED] },
            dueAt: { not: null },
            threadId: { in: threadIds },
            sourceId: { not: null },
          },
          select: {
            threadId: true,
            dueAt: true,
            evidenceText: true,
            dueText: true,
            sourceId: true,
          },
          orderBy: { dueAt: "asc" },
          take: COMMITMENT_READ_LIMIT,
        });
  const sourceIds = [...new Set(commitments.flatMap((c) => (c.sourceId ? [c.sourceId] : [])))];
  const sources =
    sourceIds.length === 0
      ? []
      : await prisma.emailMessage.findMany({
          where: { userId, id: { in: sourceIds } },
          select: { id: true, linkedInboxAccountId: true },
        });
  const commitmentDue = earliestCommitmentDueByThread(
    commitments,
    new Map(sources.map((s) => [s.id, s.linkedInboxAccountId])),
  );
  const askBySource = new Map([...facts].map(([id, row]) => [id, earliestAskDue(row.facts)]));
  const entries = mails.map((m): [string, DueInputs] => [
    m.id,
    {
      ask: askBySource.get(m.id) ?? null,
      commitment: m.threadId
        ? (commitmentDue.get(threadKey(m.linkedInboxAccountId, m.threadId)) ?? null)
        : null,
    },
  ]);
  return { entries, timeZone: normalizeTimeZone(config?.timezone) };
}

/**
 * A text as timestamptz when it is a usable due (usableDueString), else NULL —
 * never a cast error, so one odd stored value cannot fail the QUEUE page. The
 * pattern is the facts-schema shape; the CASE adds its calendar checks (the
 * month's last day, leap years, no year 0). CASE arms run in order, so a cast
 * only meets text the pattern has passed; the time parts compare as two-digit
 * text, which cannot fail whatever order an AND runs in. Literal SQL only.
 */
export function safeTimestamptz(text: Prisma.Sql): Prisma.Sql {
  const year = Prisma.sql`substr(${text}, 1, 4)::int`;
  const month = Prisma.sql`substr(${text}, 6, 2)::int`;
  const day = Prisma.sql`substr(${text}, 9, 2)::int`;
  const leap = Prisma.sql`((${year} % 4 = 0 AND ${year} % 100 <> 0) OR ${year} % 400 = 0)`;
  return Prisma.sql`CASE
    WHEN ${text} IS NULL THEN NULL
    WHEN ${text} !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN NULL
    WHEN ${year} = 0 OR ${month} NOT BETWEEN 1 AND 12 OR ${day} < 1 THEN NULL
    WHEN ${day} > (CASE WHEN ${month} = 2 THEN (CASE WHEN ${leap} THEN 29 ELSE 28 END)
                        WHEN ${month} IN (4, 6, 9, 11) THEN 30 ELSE 31 END) THEN NULL
    WHEN substr(${text}, 12, 2) > '23' OR substr(${text}, 15, 2) > '59' THEN NULL
    WHEN substr(${text}, 17, 1) = ':' AND substr(${text}, 18, 2) > '59' THEN NULL
    WHEN right(${text}, 1) <> 'Z' AND (substr(right(${text}, 6), 2, 2) > '14' OR right(${text}, 2) > '59') THEN NULL
    ELSE (${text})::timestamptz
  END`;
}

/**
 * The deadline of the lane view's `e` (EmailMessage) / `a` (AttentionItem,
 * LEFT JOINed) in SQL, as resolveDue reads it: v3Due, else the earliest
 * usable asks[].due, else the earliest open user-owed commitment due in the
 * same thread and account. The QUEUE lane is all QUEUE mail, so the lane
 * rule of resolveDue holds without a test here. Correlated lookups on unique
 * or indexed keys (AttentionFacts by source, Commitment by userId + threadId).
 * Enum values are literal SQL (a bound text parameter would not compare).
 */
export function dueAtSql(): Prisma.Sql {
  const askDue = safeTimestamptz(Prisma.sql`ask.value->>'due'`);
  return Prisma.sql`COALESCE(
    (a."v3Due" AT TIME ZONE 'UTC'),
    (SELECT MIN(${askDue})
       FROM "AttentionFacts" f
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(f."facts"->'asks') = 'array' THEN f."facts"->'asks' ELSE '[]'::jsonb END
       ) AS ask(value)
      WHERE f."userId" = e."userId" AND f."source" = 'EMAIL' AND f."sourceId" = e."id"),
    (SELECT MIN(c."dueAt" AT TIME ZONE 'UTC')
       FROM "Commitment" c
       JOIN "EmailMessage" s ON s."id" = c."sourceId" AND s."userId" = c."userId"
      WHERE c."userId" = e."userId" AND e."threadId" IS NOT NULL AND c."threadId" = e."threadId"
        AND c."status" = 'OPEN' AND c."sourceType" = 'EMAIL'
        AND c."owner" IN ('USER', 'TEAM', 'UNKNOWN') AND c."dueAt" IS NOT NULL
        AND s."linkedInboxAccountId" IS NOT DISTINCT FROM e."linkedInboxAccountId")
  )`;
}
