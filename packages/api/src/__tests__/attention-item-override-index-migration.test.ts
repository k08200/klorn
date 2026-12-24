/**
 * AttentionItem_manual_override_idx: the correction reads (judge few-shots,
 * correction eval, learned-rule recompute) take a user's manual overrides of
 * mail lanes newest first. Without an index that fits they scanned every
 * AttentionItem of the user. The migration adds one partial index and nothing
 * else, and gives up quickly instead of queueing writes.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const migrationsDir = join(prismaDir, "migrations");
const MIGRATION = "20261222080000_attention_item_override_index";

const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const sql = () =>
  readFileSync(join(migrationsDir, MIGRATION, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

describe("AttentionItem manual-override index migration", () => {
  it("exists as a migration directory, after the calendar chat-draft key", () => {
    expect(migrationNames).toContain(MIGRATION);
    expect(MIGRATION > "20261218120000_calendar_event_chat_draft_id").toBe(true);
  });

  it("creates exactly the partial index the correction reads use", () => {
    expect(sql()).toContain(
      `CREATE INDEX IF NOT EXISTS "AttentionItem_manual_override_idx" ON "AttentionItem" ("userId", "updatedAt" DESC) WHERE "isManualOverride" AND "source" = 'EMAIL';`,
    );
  });

  it("is expand-only: no other statement but the lock timeout", () => {
    const statements = sql()
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect(sql()).not.toMatch(/\b(DROP|ALTER|UPDATE|DELETE)\b/i);
  });

  it("is named in the schema next to the model, since Prisma cannot declare a partial index", () => {
    const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
    expect(schema).toContain('"AttentionItem_manual_override_idx"');
  });
});
