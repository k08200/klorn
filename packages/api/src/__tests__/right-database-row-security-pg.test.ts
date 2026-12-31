import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Whether a second process looks at the right database, asked as a role that
// row security binds (klorn_app in docs/rls-rollout.md). Such a role sees no
// user without the system setting: a full database would pass for an empty one.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const { url, restricted, role, password } = vi.hoisted(() => {
  const role = `klorn_look_${process.pid}`;
  const password = "only-for-this-test";
  const value = process.env.KLORN_TEST_PG_URL;
  if (!value) return { url: undefined, restricted: "", role, password };
  const own = new URL(value);
  own.username = role;
  own.password = password;
  process.env.DATABASE_URL = own.toString();
  return { url: value, restricted: own.toString(), role, password };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { databaseChecks, warmUp } = await import("../handover/warm-up.js");
const { prisma } = await import("../db.js");
const describePg = url ? describe : describe.skip;

describePg("the look for the right database under row security", () => {
  const owner = new PrismaClient({ datasourceUrl: url ?? "postgresql://unused" });
  let userId = "";

  beforeAll(async () => {
    for (const sql of [
      `CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
      `GRANT USAGE ON SCHEMA public TO ${role}`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`,
    ])
      await owner.$executeRawUnsafe(sql);
    const email = `look-${randomUUID()}@test.local`;
    userId = (await owner.user.create({ data: { email } })).id;
  });
  afterAll(async () => {
    await prisma.$disconnect();
    // Only what this file made: its user, and its role with the role's grants.
    await owner.user.deleteMany({ where: { id: userId } });
    await owner.$executeRawUnsafe(`DROP OWNED BY ${role}`);
    await owner.$executeRawUnsafe(`DROP ROLE ${role}`);
    await owner.$disconnect();
  });

  it("is bound by row security here: without the setting it sees nobody", async () => {
    expect(await prisma.user.count()).toBe(0);
    expect(await owner.user.count()).toBeGreaterThan(0);
  });

  it("the warm-up finds its user, and not one who is not there", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const look = async (id: string) =>
      (
        await warmUp(
          {},
          databaseChecks(id, async () => true),
        )
      ).ok;
    expect(await look(userId)).toBe(true);
    expect(await look(randomUUID())).toBe(false);
    vi.restoreAllMocks();
  });

  it("the start of a second process goes on", () => {
    const bin = mkdtempSync(join(tmpdir(), "start-sh-"));
    const say = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    say("npx", 'echo migrate >> "$RAN"');
    say("sleep", "exit 0");
    // The look itself is real; only the server is not started.
    say("node", 'if [ "$1" = -e ]; then exec "$REAL_NODE" "$@"; fi; echo server >> "$RAN"');
    const ran = join(bin, "ran.txt");
    writeFileSync(ran, "");
    const { status, stdout } = spawnSync("sh", [join(__dirname, "../../scripts/start.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        REAL_NODE: process.execPath,
        RAN: ran,
        API_START_ROLE: "standby",
        DATABASE_URL: restricted,
      },
    });
    expect(stdout).not.toContain("REFUSED");
    expect(status).toBe(0);
    expect(readFileSync(ran, "utf8").trim().split("\n")).toEqual(["migrate", "server"]);
  }, 60_000);
});
