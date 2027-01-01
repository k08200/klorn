/**
 * What several reads together gave, kept in memory while the database says that
 * none of it changed. An open app asks for the same list every minute, all day;
 * then one short text crosses the wire instead of every row of it.
 *
 * The database is asked every time, before the rows are read, so a change made by
 * any process is seen by the next read. In memory only (kept-rows-memory.ts).
 */

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db.js";
import { drop, dropIdle, keep, keptRow, touch } from "./kept-rows-memory.js";
import { logDbFailure } from "./report-db-failure.js";

/** A list of 200 open items with their mail is under this. */
const MAX_BYTES_PER_ANSWER = 2_000_000;

interface Loaded<T> {
  answer: T;
  /** false: a part could not be read. The answer is given, not kept. */
  whole: boolean;
}

interface Question<T> {
  userId: string;
  /** Unique among all questions of a user. */
  name: string;
  /** Texts that together change with every change of the answer; null counts too. */
  versions: readonly Prisma.Sql[];
  /** `previous`: the last answer, now outdated, to take unchanged rows from. */
  load: (previous: T | undefined) => Promise<Loaded<T>>;
}

/** undefined when it cannot be read: the rows themselves say whether the database answers. */
async function versionOf<T>({ name, versions }: Question<T>): Promise<string | undefined> {
  const parts = versions.map((part) => Prisma.sql`COALESCE((${part})::text, '-')`);
  try {
    const rows = await prisma.$queryRaw<{ version: string }[]>(
      Prisma.sql`SELECT md5(concat_ws('|', ${Prisma.join(parts)})) AS "version"`,
    );
    return rows[0]?.version;
  } catch (err) {
    logDbFailure("[KEPT-ANSWERS] no version read", err, { ids: { question: name } });
    return undefined;
  }
}

/** The answer is shared between its readers: never change it in place. */
export async function keptAnswer<T extends object>(question: Question<T>): Promise<T> {
  const now = Date.now();
  dropIdle(now);
  const name = `answer:${question.name}\n${question.userId}`;
  const version = await versionOf(question);
  const entry = keptRow(name);
  if (entry && version !== undefined && entry.version === version) {
    touch(name, entry, now);
    return entry.row as T;
  }
  const { answer, whole } = await question.load(entry?.row as T | undefined);
  if (whole && version !== undefined) keep(name, version, answer, now, MAX_BYTES_PER_ANSWER);
  else drop(name);
  return answer;
}

/** What a question asks for beside its user, short enough for its `name`. */
export const questionKey = (asked: unknown): string =>
  createHash("sha256").update(JSON.stringify(asked)).digest("base64url");

/**
 * How many rows there are and the sum of a hash of each one's `columns`: its id
 * with its stamp, or all it says where the table has no stamp. Not the newest
 * stamp: a slow transaction may bring a row with an older one. Not the sum of
 * the stamps alone: one row going while another comes could leave that as it was.
 */
export const rowsVersion = (from: Prisma.Sql, columns: readonly Prisma.Sql[]): Prisma.Sql =>
  Prisma.sql`SELECT count(*) || ':' || sum(hashtextextended(ROW(${Prisma.join([...columns])})::text, 0)::numeric)
    FROM ${from}`;
