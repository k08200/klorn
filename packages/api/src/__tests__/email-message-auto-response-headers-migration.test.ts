/**
 * EmailMessage.autoResponseHeaders: the RFC 3834 headers of a received mail
 * (Auto-Submitted, Precedence, List-Id, X-Autoreply, X-Autorespond,
 * X-Auto-Response-Suppress), stored as received at ingest so both unattended
 * reply paths can refuse machine and list mail from the DB (epic #1844, PR1b).
 * EmailMessage is written by every sync and start.sh migrates while the
 * previous instance still serves, so the one statement stays metadata-only (a
 * nullable column, no default, no index, no backfill) under a lock timeout.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const migrationsDir = join(prismaDir, "migrations");
const MIGRATION = "20261130090000_email_message_auto_response_headers";

const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const readStatements = () =>
  readFileSync(join(migrationsDir, MIGRATION, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .split(/;\s*/)
    .filter((statement) => statement.length > 0);

describe("EmailMessage autoResponseHeaders migration", () => {
  // "and nothing sorts after it" was here until 2026-12-01. That assertion
  // could only ever hold until the next migration landed — any migration —
  // so it was a tripwire on unrelated work rather than a guard on this
  // column. What matters is that the migration is present and says what the
  // schema says, which the rest of this file checks.
  it("exists", () => {
    expect(migrationNames).toContain(MIGRATION);
  });

  it("adds one nullable JSONB column under a lock timeout, and nothing else", () => {
    expect(readStatements()).toEqual([
      `SET LOCAL lock_timeout = '5s'`,
      `ALTER TABLE "EmailMessage" ADD COLUMN "autoResponseHeaders" JSONB`,
    ]);
  });

  it("matches the schema: an optional Json on EmailMessage", () => {
    const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
    const model = schema.slice(schema.indexOf("model EmailMessage {"));
    expect(model.slice(0, model.indexOf("\n}"))).toMatch(/\n\s+autoResponseHeaders\s+Json\?/);
  });
});
