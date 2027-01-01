/**
 * What the screens read of the four states: a page of matters, the numbers, the neighbours of
 * an open mail, and the state of any mail on a list. All of it over state-sql.ts.
 */

import type {
  MailStateCounts,
  MailStateInfo,
  MailStateSource,
  MailStateView,
  ShownMailState,
} from "@klorn/contract";
import type { MailMatter } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { withStatementTimeout } from "../db-statement-timeout.js";
import { type InboxScope, inboxSql, listFiltersSql } from "../judge/email-lanes.js";
import { wordsStateHour } from "../judge/v3/due-clock.js";
import { getUserTimeZone } from "../user-timezone.js";
import { parseLearnedReason } from "./learning.js";
import { threadKeyOf } from "./matters.js";
import { sentOnlySql } from "./sent-only.js";
import { isDoubt } from "./settle.js";
import { MATTER_JOIN, MATTER_KEY, SHOWN_STATE, stateSql, UNSORTED_DAYS } from "./state-sql.js";
import { silentSince, whyLine } from "./why.js";

const SHOWN: readonly ShownMailState[] = ["mine", "waiting", "see", "done", "later", "unsorted"];
const VIEWS: readonly MailStateView[] = [...SHOWN, "all"];

export function parseStateView(value: unknown): MailStateView | null {
  return (VIEWS as readonly unknown[]).includes(value) ? (value as MailStateView) : null;
}

export const emptyStateCounts = (): MailStateCounts => ({
  mine: 0,
  waiting: 0,
  see: 0,
  done: 0,
  later: 0,
  unsorted: 0,
});

export interface StateViewQuery {
  userId: string;
  view: MailStateView;
  scope: InboxScope;
  filter?: string;
  category?: string;
  search?: string;
}

function viewSql(query: StateViewQuery): Prisma.Sql {
  return Prisma.sql`FROM "EmailMessage" e
    ${MATTER_JOIN}
    WHERE e."userId" = ${query.userId}
      ${query.view === "all" ? Prisma.empty : stateSql(query.view)}
      ${inboxSql(query.scope)}
      ${listFiltersSql(query)}`;
}

/** What is the owner's by when it is due, the late first; everything else newest first. */
const orderSql = (view: MailStateView): Prisma.Sql =>
  view === "mine"
    ? Prisma.sql`"dueAt" ASC NULLS LAST, "receivedAt" DESC, id DESC`
    : Prisma.sql`"receivedAt" DESC, id DESC`;

/** One row per matter: its newest mail in the view. */
const mattersSql = (query: StateViewQuery): Prisma.Sql => Prisma.sql`
  SELECT DISTINCT ON (${MATTER_KEY})
         e."id" AS id, e."receivedAt" AS "receivedAt", mm."dueAt" AS "dueAt"
  ${viewSql(query)}
  ORDER BY ${MATTER_KEY}, e."receivedAt" DESC, e."id" DESC`;

export async function pageMatters(
  query: StateViewQuery & { skip: number; take: number },
): Promise<{ ids: string[]; total: number }> {
  if (query.scope.kind === "unknown") return { ids: [], total: 0 };
  return withStatementTimeout(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; total: number }>>(Prisma.sql`
      WITH matters AS (${mattersSql(query)})
      SELECT id, (COUNT(*) OVER ())::int AS total FROM matters
      ORDER BY ${orderSql(query.view)}
      LIMIT ${query.take} OFFSET ${query.skip}`);
    if (rows.length > 0 || query.skip === 0) {
      return { ids: rows.map(({ id }) => id), total: Number(rows[0]?.total ?? 0) };
    }
    const [count] = await tx.$queryRaw<Array<{ total: number }>>(Prisma.sql`
      WITH matters AS (${mattersSql(query)}) SELECT COUNT(*)::int AS total FROM matters`);
    return { ids: [], total: Number(count?.total ?? 0) };
  });
}

/**
 * Previous and next of an open mail in the list it was opened from. The open mail's matter
 * takes part wherever it stands now, so that the walk goes on after it was moved out.
 */
export async function neighbourMatters(
  query: StateViewQuery & { emailId: string },
): Promise<{ newerId: string | null; olderId: string | null }> {
  if (query.scope.kind === "unknown") return { newerId: null, olderId: null };
  const rows = await withStatementTimeout((tx) =>
    tx.$queryRaw<Array<{ id: string; step: number }>>(Prisma.sql`
      WITH here AS (
        SELECT ${MATTER_KEY} AS key, e."id" AS id, e."receivedAt" AS "receivedAt",
               mm."dueAt" AS "dueAt"
        FROM "EmailMessage" e ${MATTER_JOIN}
        WHERE e."userId" = ${query.userId} AND e."id" = ${query.emailId}
      ),
      matters AS (
        SELECT DISTINCT ON (key) key, id, "receivedAt", "dueAt" FROM (
          SELECT ${MATTER_KEY} AS key, e."id" AS id, e."receivedAt" AS "receivedAt",
                 mm."dueAt" AS "dueAt"
          ${viewSql(query)}
          UNION ALL SELECT key, id, "receivedAt", "dueAt" FROM here
        ) every ORDER BY key, "receivedAt" DESC, id DESC
      ),
      numbered AS (
        SELECT key, id, ROW_NUMBER() OVER (ORDER BY ${orderSql(query.view)}) AS rn FROM matters
      ),
      anchor AS (SELECT rn FROM numbered WHERE key = (SELECT key FROM here))
      SELECT n.id AS id, (n.rn - anchor.rn)::int AS step
      FROM numbered n, anchor WHERE n.rn IN (anchor.rn - 1, anchor.rn + 1)`),
  );
  const at = (step: number) => rows.find((row) => Number(row.step) === step)?.id ?? null;
  return { newerId: at(-1), olderId: at(1) };
}

/**
 * Matters per state, each once; `mine` here is the number every screen shows. `version` is
 * another one when a matter, a mail or its read mark changed: a list is then read again.
 */
export async function readStates(
  userId: string,
  scope: InboxScope,
): Promise<{ counts: MailStateCounts; version: string }> {
  const counts = emptyStateCounts();
  if (scope.kind === "unknown") return { counts, version: "" };
  const rows = await withStatementTimeout((tx) =>
    tx.$queryRaw<Array<{ state: ShownMailState; matters: number; stamp: string }>>(Prisma.sql`
      SELECT ${SHOWN_STATE} AS state, COUNT(DISTINCT ${MATTER_KEY})::int AS matters,
             concat_ws('.', COUNT(*), COUNT(*) FILTER (WHERE NOT e."isRead"),
               (extract(epoch FROM MAX(mm."updatedAt")) * 1000)::bigint) AS stamp
      FROM "EmailMessage" e
      ${MATTER_JOIN}
      WHERE e."userId" = ${userId}
        ${inboxSql(scope)}
        AND (mm."state" <> 'new'
          OR e."receivedAt" >= (now() AT TIME ZONE 'UTC') - make_interval(days => ${UNSORTED_DAYS}::int))
      GROUP BY 1
      UNION ALL
      SELECT ${SHOWN_STATE}, COUNT(*)::int, concat_ws('.', 'sent', COUNT(*),
             (extract(epoch FROM MAX(mm."updatedAt")) * 1000)::bigint)
      ${sentOnlySql(userId, scope)} GROUP BY 1`),
  );
  for (const { state, matters } of rows) counts[state] += Number(matters);
  const version = rows.map(({ state, matters, stamp }) => `${state}${matters}.${stamp}`).sort();
  return { counts, version: version.join("-") };
}

export const countMatters = async (userId: string, scope: InboxScope): Promise<MailStateCounts> =>
  (await readStates(userId, scope)).counts;

const UNSORTED: MailStateInfo = {
  state: "unsorted",
  why: null,
  quote: null,
  dueAt: null,
  missed: false,
  caution: false,
  source: "rule",
  mails: 1,
};

/** One line for all of them: parcels on their way (59), and adverts. */
const PILES: Readonly<Record<string, "ads" | "parcels">> = {
  s59: "parcels",
  s72: "ads",
  s73: "ads",
};

export function infoOf(
  matter: MailMatter,
  mails: number,
  now: Date,
  timeZone: string,
  language: string | null,
): MailStateInfo {
  if (matter.state === "new") return { ...UNSORTED, mails };
  const later = matter.laterUntil !== null && matter.laterUntil > now;
  const silent =
    !later &&
    matter.state === "waiting" &&
    matter.comesBackAt !== null &&
    matter.comesBackAt <= now;
  const state = later ? "later" : silent ? "mine" : (matter.state as ShownMailState);
  const mine = state === "mine";
  const dueAt = mine ? matter.dueAt : null;
  const hour = dueAt && matter.quote ? wordsStateHour(matter.quote, dueAt, timeZone) : false;
  const pile = mine || later ? undefined : PILES[matter.reason];
  return {
    state,
    why: silent
      ? matter.sentAt
        ? silentSince(matter.sentAt, timeZone, language)
        : whyLine("late", language)
      : whyLine(later ? "later" : matter.reason, language),
    quote: mine && !silent ? matter.quote : null,
    dueAt: dueAt?.toISOString() ?? null,
    ...(dueAt && !hour ? { dueTimeKnown: false as const } : {}),
    missed: state === "done" && matter.reason === "s56",
    caution: matter.reason === "caution",
    source: matter.source as MailStateSource,
    ...(mine && isDoubt(matter.reason) ? { ask: true as const } : {}),
    ...(state !== "later" && parseLearnedReason(matter.reason) ? { learned: true as const } : {}),
    ...(pile ? { pile } : {}),
    mails,
  };
}

export interface ListedMail {
  id: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
}

/** The state of each of these mails, by mail id; a mail without a matter is not sorted yet. */
export async function stateInfoFor(
  userId: string,
  mails: readonly ListedMail[],
  language: string | null,
  now = new Date(),
): Promise<Map<string, MailStateInfo>> {
  if (mails.length === 0) return new Map();
  const keys = new Map(mails.map((mail) => [mail.id, threadKeyOf(mail)]));
  const [threads, timeZone] = await Promise.all([
    prisma.mailMatterThread.findMany({
      where: { userId, threadKey: { in: [...new Set(keys.values())] } },
      select: { threadKey: true, matter: true },
    }),
    getUserTimeZone(userId),
  ]);
  const matters = new Map(threads.map(({ threadKey, matter }) => [threadKey, matter]));
  const ids = [...new Set(threads.map(({ matter }) => matter.id))];
  const counts =
    ids.length === 0
      ? []
      : await prisma.$queryRaw<Array<{ id: string; mails: number }>>(Prisma.sql`
          SELECT mm."id" AS id, COUNT(*)::int AS mails
          FROM "EmailMessage" e ${MATTER_JOIN}
          WHERE e."userId" = ${userId} AND mm."id" IN (${Prisma.join(ids)})
            AND e."threadId" IS NOT NULL
          GROUP BY mm."id"`);
  const sizes = new Map(counts.map((row) => [row.id, Number(row.mails)]));
  return new Map(
    [...keys].map(([id, key]) => {
      const matter = matters.get(key);
      const info = matter
        ? infoOf(matter, sizes.get(matter.id) ?? 1, now, timeZone, language)
        : UNSORTED;
      return [id, info];
    }),
  );
}
