/**
 * Rows that are read again and again but seldom change, kept in memory.
 *
 * The database is asked every time, but only which of the kept rows are no
 * longer as they were: for unchanged rows the answer is empty. So a change made
 * by any process is seen by the next read, and a row that is gone, or belongs to
 * another user, is never served. In memory only, per process (kept-rows-memory.ts).
 */

import { Prisma } from "@prisma/client";
import { prisma } from "./db.js";
import { drop, dropIdle, type Entry, keep, keptRow, touch } from "./kept-rows-memory.js";

/** The version of a row that does not exist. */
const ABSENT = "";

/** A row and the version it is at; one without a version is read. */
export interface RowRef {
  key: string;
  version: string | undefined;
}

interface Source<Row> {
  /** Unique among all sources. */
  name: string;
  /** Reads these rows of the user, whole; a missing one is left out. */
  load: (userId: string, keys: string[]) => Promise<Row[]>;
  keyOf: (row: Row) => string;
  /** Changes with every change of the row. undefined: do not keep it. */
  versionOf: (row: Row) => string | undefined;
}

/** Rows whose current version the caller's own query has just read. */
export class KeptRows<Row extends object> {
  constructor(protected readonly source: Source<Row>) {}

  protected nameOf(userId: string, key: string): string {
    return `${this.source.name}\n${userId}\n${key}`;
  }

  /** The rows by key. A row deleted since `refs` was read is left out. */
  async readAt(userId: string, refs: readonly RowRef[]): Promise<Map<string, Row>> {
    const now = Date.now();
    dropIdle(now);
    const found = new Map<string, Row>();
    const missing: string[] = [];
    for (const { key, version } of refs) {
      const entry = keptRow(this.nameOf(userId, key));
      if (entry?.row && entry.version === version) this.serve(userId, key, entry, now, found);
      else missing.push(key);
    }
    await this.loadInto(found, userId, missing, now);
    return found;
  }

  protected serve(
    userId: string,
    key: string,
    entry: Entry,
    now: number,
    found: Map<string, Row>,
  ): void {
    touch(this.nameOf(userId, key), entry, now);
    if (entry.row) found.set(key, { ...(entry.row as Row) });
  }

  /** Reads `keys` and keeps them; gives back those that have no row. */
  protected async loadInto(
    found: Map<string, Row>,
    userId: string,
    keys: string[],
    now: number,
  ): Promise<string[]> {
    if (keys.length === 0) return [];
    for (const row of await this.source.load(userId, keys)) {
      const key = this.source.keyOf(row);
      const version = this.source.versionOf(row);
      if (version === undefined) drop(this.nameOf(userId, key));
      else keep(this.nameOf(userId, key), version, row, now);
      found.set(key, { ...row });
    }
    return keys.filter((key) => !found.has(key));
  }
}

interface CheckedSource<Row> extends Source<Row> {
  /** The table, as `t`: one row per user and key. */
  table: Prisma.Sql;
  /** What is true of the row with this key, beside its user. */
  match: Prisma.Sql;
  /** `versionOf` as the database computes it, as text. */
  version?: Prisma.Sql;
}

/** `updatedAt` as a version: every write to these tables stamps it. */
export const updatedAtVersion = ({ updatedAt }: { updatedAt: Date }): string | undefined =>
  updatedAt instanceof Date ? String(updatedAt.getTime()) : undefined;
const UPDATED_AT_VERSION = Prisma.sql`(extract(epoch FROM t."updatedAt") * 1000)::bigint::text`;

/** Rows looked up by key alone: the database says which of the kept ones changed. */
export class CheckedRows<Row extends object> extends KeptRows<Row> {
  constructor(private readonly checked: CheckedSource<Row>) {
    super(checked);
  }

  /** The user's rows by key; a key without a row is left out. */
  async read(userId: string, keys: readonly string[]): Promise<Map<string, Row>> {
    const now = Date.now();
    dropIdle(now);
    const known: (Entry & { key: string })[] = [];
    const missing: string[] = [];
    for (const key of new Set(keys)) {
      const entry = keptRow(this.nameOf(userId, key));
      if (entry) known.push({ ...entry, key });
      else missing.push(key);
    }
    const changed = await this.changedAmong(userId, known);
    const found = new Map<string, Row>();
    for (const { key, ...entry } of known) {
      if (changed.has(key)) missing.push(key);
      else this.serve(userId, key, entry, now, found);
    }
    const absent = await this.loadInto(found, userId, missing, now);
    for (const key of absent) keep(this.nameOf(userId, key), ABSENT, null, now);
    return found;
  }

  private async changedAmong(
    userId: string,
    known: readonly { key: string; version: string }[],
  ): Promise<Set<string>> {
    if (known.length === 0) return new Set();
    const { table, match, version = UPDATED_AT_VERSION } = this.checked;
    const rows = await prisma.$queryRaw<{ key: string }[]>(Prisma.sql`
      SELECT k."key"
      FROM unnest(${known.map(({ key }) => key)}::text[], ${known.map((row) => row.version)}::text[])
        AS k("key", "version")
      LEFT JOIN ${table} t ON t."userId" = ${userId} AND ${match}
      WHERE COALESCE(${version}, ${ABSENT}::text) <> k."version"`);
    return new Set(rows.map(({ key }) => key));
  }
}
