/**
 * Consent is the user's alone (epic #1844, "per-contact consent"). A
 * ContactAutonomyGrant lets Klorn answer someone unattended, so nothing but the
 * user may create or change one: not a model's output, an agent tool, an MCP
 * call, a PendingAction, an org admin, a rule, a sync or a learning job. This
 * pins the only paths that can reach a write:
 *   - the store (agentcore/autonomy-grants.ts) is the only file that writes the
 *     table through Prisma; the account wipe deletes it (purge-user-data.ts);
 *   - the write functions are imported only by the session-authenticated user
 *     routes and by the inbox-unlink paths (revokeInboxGrants).
 * A new importer has to be added here on purpose, with a reason.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { posixRelative } from "./helpers/posix-relative.js";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const files = sourceFiles(srcDir).map((full) => ({
  path: posixRelative(srcDir, full).split("\\").join("/"),
  text: readFileSync(full, "utf8"),
}));

/** Who may import each write function, and why. */
const WRITE_IMPORTERS: Record<string, Record<string, string>> = {
  grantContact: { "routes/autonomy-grants.ts": "the user's own approve route (session auth)" },
  revokeGrant: { "routes/autonomy-grants.ts": "the user's own revoke route (session auth)" },
  revokeInboxGrants: {
    "agentcore/autonomy-unlink.ts": "the wrapper the unlink routes call before deleting",
  },
};

/** Who may call the unlink wrapper (it revokes grants), and why. */
const UNLINK_IMPORTERS: Record<string, string> = {
  "routes/auth.ts": "unlinking a Google inbox, or disconnecting the primary account",
  "routes/imap-connect.ts": "unlinking an IMAP inbox",
  "routes/outlook-auth.ts": "unlinking an Outlook inbox",
};

const STORE = "agentcore/autonomy-grants.ts";

describe("ContactAutonomyGrant write paths", () => {
  it("is written through Prisma only by the store (and deleted by the account wipe)", () => {
    const writes = files.filter(
      (f) =>
        /contactAutonomyGrant\s*\.\s*(create|createMany|update|updateMany|upsert|delete)\b/.test(
          f.text,
        ) && f.path !== STORE,
    );
    expect(writes.map((f) => f.path)).toEqual([]);
    const deletes = files.filter(
      (f) => /contactAutonomyGrant\s*\.\s*deleteMany\b/.test(f.text) && f.path !== STORE,
    );
    expect(deletes.map((f) => f.path)).toEqual(["purge-user-data.ts"]);
  });

  for (const [fn, allowed] of Object.entries(WRITE_IMPORTERS)) {
    it(`${fn} is imported only where the user acts`, () => {
      const importers = files
        .filter((f) => f.path !== STORE)
        .filter((f) =>
          new RegExp(
            `import\\s*\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*from\\s*"[^"]*autonomy-grants\\.js"`,
          ).test(f.text),
        )
        .map((f) => f.path)
        .sort();
      expect(importers).toEqual(Object.keys(allowed).sort());
    });
  }

  it("the unlink wrapper is called only by the unlink routes", () => {
    const importers = files
      .filter((f) =>
        /import\s*\{[^}]*\brevokeGrantsBeforeUnlink\b[^}]*\}\s*from\s*"[^"]*autonomy-unlink\.js"/.test(
          f.text,
        ),
      )
      .map((f) => f.path)
      .sort();
    expect(importers).toEqual(Object.keys(UNLINK_IMPORTERS).sort());
  });

  it("the store is never imported by an agent, tool, MCP, rule, sync or learning module for writes", () => {
    // Read helpers (consentFor, listing) may be imported anywhere; the write
    // functions are pinned above. This catches a namespace import that would
    // dodge the named-import check.
    const namespaceImports = files.filter((f) =>
      /import\s*\*\s*as\s+\w+\s+from\s*"[^"]*autonomy-grants\.js"/.test(f.text),
    );
    expect(namespaceImports.map((f) => f.path)).toEqual([]);
  });

  it("the routes that write are session-authenticated (never API keys)", () => {
    const routes = files.find((f) => f.path === "routes/autonomy-grants.ts");
    expect(routes, "routes/autonomy-grants.ts exists").toBeDefined();
    const text = routes?.text ?? "";
    // Every mutating route carries requireAuth and no API-key handler.
    const mutating = [...text.matchAll(/app\.(post|put|patch|delete)\([^)]*\)/gs)].map((m) => m[0]);
    expect(mutating.length).toBeGreaterThan(0);
    for (const route of mutating) expect(route).toContain("requireAuth");
    expect(text).not.toMatch(/authenticateApiKey|requireApiKey|apiKeyAuth/);
  });

  it("the user's data export includes every approval, revoked ones too", () => {
    const core = files.find((f) => f.path === "routes/core.ts")?.text ?? "";
    expect(core).toContain("listGrants(userId),");
    expect(core).toMatch(/\n\s+contactAutonomyGrants,\n\s+exportedAt:/);
  });

  it("every unlink revokes the approvals BEFORE it deletes the inbox", () => {
    // Revoke first, strictly: if it fails the unlink stops, so a primary
    // approval can never survive a disconnect and revive on reconnect.
    for (const path of Object.keys(UNLINK_IMPORTERS)) {
      const text = files.find((f) => f.path === path)?.text ?? "";
      const calls = [...text.matchAll(/await revokeGrantsBeforeUnlink\(/g)];
      expect(calls.length, path).toBeGreaterThan(0);
      for (const call of calls) {
        const after = text.slice(call.index ?? 0, (call.index ?? 0) + 900);
        expect(after, path).toMatch(/deleteMany\(|removeAndRevokeGoogle\(/);
      }
    }
  });
});
