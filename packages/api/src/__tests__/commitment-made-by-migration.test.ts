/**
 * Commitment.madeBy: who wrote the message a promise was read from, kept apart
 * from `owner` (who has to act). The migration adds one enum column to an
 * existing table. It must not rewrite or guess anything: every existing row
 * becomes UNKNOWN, and adding the column must not block writes for long.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const migrationsDir = join(prismaDir, "migrations");
const MIGRATION = "20261202020000_commitment_made_by";

const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const sql = () =>
  readFileSync(join(migrationsDir, MIGRATION, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ");

const schema = () => readFileSync(join(prismaDir, "schema.prisma"), "utf8");

describe("Commitment.madeBy migration", () => {
  it("exists as a migration directory, after the SentMessage thread index", () => {
    expect(migrationNames).toContain(MIGRATION);
    expect(MIGRATION > "20261201120000_sent_message_thread_index").toBe(true);
  });

  it("creates the four authors, with UNKNOWN for rows no one can vouch for", () => {
    expect(sql()).toContain(
      `CREATE TYPE "CommitmentAuthor" AS ENUM ('USER', 'KLORN', 'COUNTERPARTY', 'UNKNOWN');`,
    );
  });

  it("adds the column NOT NULL with a constant default, so existing rows become UNKNOWN and nothing is rewritten", () => {
    expect(sql()).toContain(
      `ALTER TABLE "Commitment" ADD COLUMN "madeBy" "CommitmentAuthor" NOT NULL DEFAULT 'UNKNOWN';`,
    );
    expect(sql()).not.toMatch(/\bUPDATE\b/i);
  });

  it("gives up quickly instead of queueing writes behind a busy table", () => {
    expect(sql()).toContain("SET LOCAL lock_timeout = '5s';");
  });

  it("matches the schema", () => {
    expect(schema()).toMatch(/madeBy\s+CommitmentAuthor\s+@default\(UNKNOWN\)/);
    expect(schema()).toMatch(
      /enum CommitmentAuthor \{\s*USER\s*KLORN\s*COUNTERPARTY\s*UNKNOWN\s*\}/,
    );
  });
});
