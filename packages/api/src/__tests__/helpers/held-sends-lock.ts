import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll } from "vitest";

/**
 * The *-pg.test.ts files run side by side on one database, and a hand-over takes
 * over EVERY held mail in it (adoptHeldSends): a take-over in one file could send
 * the mail another file had just made due, which then read "skipped". Files that
 * hold mail share this lock; the file that plays a hand-over has it alone.
 *
 * A Postgres advisory lock on a connection of its own, so it is gone with the
 * connection even when a file dies. Call it once, before the file's other hooks.
 */
const HELD_SENDS_LOCK = 720_411_562;

export function lockHeldSends(url: string | undefined, use: "shared" | "alone"): void {
  if (!url) return;
  const own = new URL(url);
  // The lock belongs to one connection: the client may never open a second.
  own.searchParams.set("connection_limit", "1");
  let client: PrismaClient | null = null;
  beforeAll(async () => {
    client = new PrismaClient({ datasourceUrl: own.toString() });
    if (use === "alone") await client.$executeRaw`SELECT pg_advisory_lock(${HELD_SENDS_LOCK})`;
    else await client.$executeRaw`SELECT pg_advisory_lock_shared(${HELD_SENDS_LOCK})`;
  });
  afterAll(async () => {
    await client?.$disconnect();
  });
}
