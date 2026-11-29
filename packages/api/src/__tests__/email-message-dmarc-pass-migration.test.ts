/**
 * EmailMessage.dmarcPass: the receiving server's DMARC verdict for the From
 * domain, stored at ingest so the auto-mode sweep (which runs later, from the
 * DB) can refuse an unattended reply to unauthenticated mail (#678 residual,
 * epic #1844). EmailMessage is written by every sync and start.sh migrates while
 * the previous instance still serves, so the one statement stays metadata-only
 * (a nullable column, no default, no index, no backfill) under a lock timeout.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const migrationsDir = join(prismaDir, "migrations");
const MIGRATION = "20261129130000_email_message_dmarc_pass";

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

describe("EmailMessage dmarcPass migration", () => {
  it("exists as a migration directory, after the notification-language one", () => {
    expect(migrationNames).toContain(MIGRATION);
    expect(MIGRATION > "20261118120000_notification_language_retired_fold").toBe(true);
  });

  it("adds one nullable BOOLEAN column under a lock timeout, and nothing else", () => {
    expect(readStatements()).toEqual([
      `SET LOCAL lock_timeout = '5s'`,
      `ALTER TABLE "EmailMessage" ADD COLUMN "dmarcPass" BOOLEAN`,
    ]);
  });

  it("matches the schema: an optional Boolean on EmailMessage", () => {
    const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
    const model = schema.slice(schema.indexOf("model EmailMessage {"));
    expect(model.slice(0, model.indexOf("\n}"))).toMatch(/\n\s+dmarcPass\s+Boolean\?/);
  });
});
