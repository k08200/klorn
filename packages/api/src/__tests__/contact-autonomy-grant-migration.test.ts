/**
 * ContactAutonomyGrant: the user's explicit, per-contact consent for an
 * unattended action (epic #1844, design "per-contact consent"). The migration
 * is a new, empty table, so it cannot rewrite anything; what must hold is the
 * shape the design depends on:
 *   - append-only history (a re-grant is a new row), so at most ONE active
 *     grant per (user, inbox, address, action) is enforced by a PARTIAL unique
 *     index in SQL (Prisma does not model it, nor report it as drift);
 *   - owner-scoped (FK cascade on the user) and behind row-level security
 *     with the repo's two standard policies (docs/rls-rollout.md).
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const migrationsDir = join(prismaDir, "migrations");
const MIGRATION = "20261129150000_contact_autonomy_grant";

const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const sql = () =>
  readFileSync(join(migrationsDir, MIGRATION, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ");

describe("ContactAutonomyGrant migration", () => {
  it("exists as a migration directory, after the dmarcPass one", () => {
    expect(migrationNames).toContain(MIGRATION);
    expect(MIGRATION > "20261129130000_email_message_dmarc_pass").toBe(true);
  });

  it("allows at most one ACTIVE grant per user, inbox account, address and action", () => {
    expect(sql()).toContain(
      `CREATE UNIQUE INDEX "ContactAutonomyGrant_one_active" ON "ContactAutonomyGrant" ("userId", "inbox", "inboxAddress", "address", "action") WHERE "revokedAt" IS NULL`,
    );
  });

  it("cascades with the user and enables row-level security with both policies", () => {
    const text = sql();
    expect(text).toContain(
      `FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    );
    expect(text).toContain(`ALTER TABLE "ContactAutonomyGrant" ENABLE ROW LEVEL SECURITY`);
    expect(text).toContain(
      `CREATE POLICY "ContactAutonomyGrant_tenant_isolation" ON "ContactAutonomyGrant" USING ("userId" = current_setting('app.current_user_id', true))`,
    );
    expect(text).toContain(
      `CREATE POLICY "ContactAutonomyGrant_system_bypass" ON "ContactAutonomyGrant" USING (current_setting('app.bypass_rls', true) = 'on')`,
    );
  });

  it("matches the schema: the model, its enums and no Prisma-level unique on the key", () => {
    const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
    const start = schema.indexOf("model ContactAutonomyGrant {");
    expect(start).toBeGreaterThan(-1);
    const model = schema.slice(start, schema.indexOf("\n}", start));
    for (const field of [
      /\n\s+userId\s+String\n/,
      /\n\s+grantedBy\s+String\n/,
      /\n\s+inbox\s+String\n/,
      /\n\s+inboxAddress\s+String\n/,
      /\n\s+address\s+String\n/,
      /\n\s+action\s+AutonomyAction\n/,
      /\n\s+grantedVia\s+AutonomyGrantVia\n/,
      /\n\s+expiresAt\s+DateTime\?/,
      /\n\s+revokedAt\s+DateTime\?/,
      /\n\s+revokedReason\s+AutonomyRevokeReason\?/,
    ]) {
      expect(model).toMatch(field);
    }
    // History is append-only: a Prisma @@unique on the key would forbid the
    // revoked rows that a re-grant leaves behind.
    expect(model).not.toMatch(/@@unique/);
    expect(schema).toMatch(/enum AutonomyAction \{\s*REPLY\s*\}/);
    expect(schema).toMatch(/enum AutonomyRevokeReason \{\s*USER\s*INBOX_UNLINKED\s*EXPIRED\s*\}/);
  });
});
