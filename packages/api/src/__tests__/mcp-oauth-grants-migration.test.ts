/**
 * Step A7 PR 3: the MCP OAuth grant and token tables
 * (docs/mcp/oauth-authorization-server.md, "Data").
 *
 *  - Two new, empty tables: the migration rewrites nothing.
 *  - A token is stored only as a unique digest, and goes with its grant.
 *  - Grants are behind the data-wipe fence. A code approved just before a wipe
 *    may be redeemed after it; the fence outlasts a code's life, so that
 *    redemption cannot leave a connection behind. Tokens need no fence of their
 *    own: one cannot be written without its grant row.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AUTHORIZATION_CODE_TTL_MS } from "../mcp-oauth/authorization-codes.js";
import { DATA_WIPE_FENCE_MS, FENCED_MODELS, UNFENCED_MODELS } from "../privacy/data-wipe-fence.js";

const here = dirname(fileURLToPath(import.meta.url));
const prismaDir = join(here, "..", "..", "prisma");
const MIGRATION = "20261201020000_mcp_oauth_grants";

const sql = () =>
  readFileSync(join(prismaDir, "migrations", MIGRATION, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ");

const model = (name: string) => {
  const schema = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
  const start = schema.indexOf(`model ${name} {`);
  expect(start).toBeGreaterThan(-1);
  return schema.slice(start, schema.indexOf("\n}", start));
};

describe("MCP OAuth grant and token migration", () => {
  it("only creates: no existing table is altered beyond its new foreign keys", () => {
    const altered = [...sql().matchAll(/ALTER TABLE "(\w+)"/g)].map(([, table]) => table);
    expect(new Set(altered)).toEqual(new Set(["McpOAuthGrant", "McpOAuthToken"]));
    expect(sql()).not.toMatch(/\b(DROP TABLE|DROP COLUMN|UPDATE "|DELETE FROM)/);
    expect(sql()).toContain("SET LOCAL lock_timeout");
  });

  it("stores a token as a unique digest, never the token", () => {
    expect(sql()).toContain(
      `CREATE UNIQUE INDEX "McpOAuthToken_tokenHash_key" ON "McpOAuthToken"("tokenHash")`,
    );
    expect(model("McpOAuthToken")).toMatch(/\n\s+tokenHash\s+String\s+@unique/);
    expect(model("McpOAuthToken")).not.toMatch(/\n\s+token\s+String/);
  });

  it("deletes tokens with their grant, and both with the user", () => {
    for (const fk of [
      `ALTER TABLE "McpOAuthGrant" ADD CONSTRAINT "McpOAuthGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
      `ALTER TABLE "McpOAuthToken" ADD CONSTRAINT "McpOAuthToken_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "McpOAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
      `ALTER TABLE "McpOAuthToken" ADD CONSTRAINT "McpOAuthToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    ]) {
      expect(sql()).toContain(fk);
    }
  });

  it.each([
    "McpOAuthGrant",
    "McpOAuthToken",
  ])("puts %s behind row-level security with both policies", (table) => {
    expect(sql()).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
    expect(sql()).toContain(
      `CREATE POLICY "${table}_tenant_isolation" ON "${table}" USING ("userId" = current_setting('app.current_user_id', true))`,
    );
    expect(sql()).toContain(
      `CREATE POLICY "${table}_system_bypass" ON "${table}" USING (current_setting('app.bypass_rls', true) = 'on')`,
    );
  });

  it("records the consent with the grant", () => {
    for (const field of [
      /\n\s+clientId\s+String\n/,
      /\n\s+permission\s+ApiKeyPermission\n/,
      /\n\s+resource\s+String\n/,
      /\n\s+consentedAt\s+DateTime\n/,
      /\n\s+consentVersion\s+String\n/,
      /\n\s+revokedAt\s+DateTime\?/,
    ]) {
      expect(model("McpOAuthGrant")).toMatch(field);
    }
  });

  it("fences grants, for longer than an approved code can wait to be redeemed", () => {
    expect(FENCED_MODELS).toContain("McpOAuthGrant");
    expect(sql()).toContain(
      `CREATE TRIGGER "McpOAuthGrant_data_wipe_fence" BEFORE INSERT ON "McpOAuthGrant" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence()`,
    );
    expect(DATA_WIPE_FENCE_MS).toBeGreaterThan(AUTHORIZATION_CODE_TTL_MS);
    expect(UNFENCED_MODELS).toHaveProperty("McpOAuthToken");
  });
});
