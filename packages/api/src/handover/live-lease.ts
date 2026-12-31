/**
 * The database's word on which process is live, so that two never are, whatever
 * a script or a restarted machine does.
 *
 * One row of "SchedulerLease" (scheduler-lease-store.ts), renewed while the
 * process is live. Taking over needs the row free: the old process frees it once
 * its background work has ended, or it runs out LEASE_TTL_MS after a crash.
 *
 * The holder is the host name, which a container keeps when it is restarted. So
 * a process that was live before a restart finds its own name and goes on, even
 * when it was first started as a standby.
 */

import { hostname } from "node:os";
import { withSystem } from "../db-tenant.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { createPrismaLeaseStore, type LeaseStore } from "../scheduler-lease-store.js";
import { withTimeout } from "../with-timeout.js";
import { newWork } from "../work-context.js";

export const LIVE_LEASE_NAME = "api-live";
export const LIVE_LEASE_TTL_MS = 120_000;
export const LIVE_LEASE_RENEW_MS = 30_000;
/** What an exit leaves of the lease: a restart in place keeps it, a new container waits this long. */
const EXIT_TTL_MS = 5_000;
const CALL_TIMEOUT_MS = 10_000;

export interface LiveLease {
  /** Take the row if it is free, run out or ours. */
  claim(): Promise<boolean>;
  /** Give it up for the next process. Throws when the database did not take it. */
  release(): Promise<void>;
  /** Before an exit while live: keep the name, but let it run out soon. */
  leaveSoon(): Promise<void>;
  /** Whether this host was the last one to hold it. */
  wasOurs(): Promise<boolean>;
  /** Whether some process holds it and still renews it. */
  heldBySomeone(): Promise<boolean>;
}

/**
 * Whether the live process is seen renewing its row in THIS database. An empty
 * database and another one have no such row, an old copy has one that stands
 * still. Taking the row (the same time to live, a later end) counts as well.
 */
export async function liveProcessSeen(
  read: () => Promise<Date | null> = readCurrentEnd,
  waits: { everyMs: number; atMostMs: number } = { everyMs: 2_000, atMostMs: 40_000 },
): Promise<boolean> {
  const first = await read();
  if (first === null) return false;
  for (let waited = 0; waited < waits.atMostMs; waited += waits.everyMs) {
    await new Promise((resolve) => setTimeout(resolve, waits.everyMs));
    const next = await read();
    if (next !== null && next.getTime() > first.getTime()) return true;
  }
  return false;
}

async function readCurrentEnd(): Promise<Date | null> {
  const rows = await withSystem(
    (db) => db.$queryRaw<{ expiresAt: Date }[]>`
      SELECT "expiresAt" FROM "SchedulerLease"
      WHERE "name" = ${LIVE_LEASE_NAME} AND "holderId" IS NOT NULL
        AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')`,
  );
  return rows[0]?.expiresAt ?? null;
}

interface Row {
  holderId: string | null;
  current: boolean;
}

async function readRow(): Promise<Row | null> {
  const rows = await withSystem(
    (db) => db.$queryRaw<Row[]>`
      SELECT "holderId",
             "holderId" IS NOT NULL
               AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS "current"
      FROM "SchedulerLease" WHERE "name" = ${LIVE_LEASE_NAME}`,
  );
  return rows[0] ?? null;
}

export function createLiveLease(options: {
  /** Another process holds the row: this one must stop its background work. */
  onLost: () => void;
  store?: LeaseStore;
  read?: () => Promise<Row | null>;
  holder?: string;
}): LiveLease {
  const store = options.store ?? createPrismaLeaseStore();
  const read = options.read ?? readRow;
  const holder = options.holder ?? `api:${hostname()}`;
  let timer: ReturnType<typeof setInterval> | null = null;
  let renewing = false;

  const bounded = <T>(call: () => Promise<T>, label: string) =>
    withTimeout(Promise.resolve().then(call), CALL_TIMEOUT_MS, `live lease ${label}`);

  function stopRenewing(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  async function renew(): Promise<void> {
    if (renewing) return;
    renewing = true;
    try {
      const ours = await bounded(
        () => store.renew(LIVE_LEASE_NAME, holder, LIVE_LEASE_TTL_MS),
        "renew",
      );
      if (ours || !timer) return;
      stopRenewing();
      options.onLost();
    } catch (err) {
      // The database did not answer this process, so its background work gets
      // nothing done either. The next renewal keeps the row, or finds it taken.
      logDbFailure("[HANDOVER] live lease not renewed, trying again", err);
    } finally {
      renewing = false;
    }
  }

  return {
    async claim() {
      const result = await bounded(
        () => store.acquire(LIVE_LEASE_NAME, holder, LIVE_LEASE_TTL_MS),
        "claim",
      );
      if (!result.acquired) return false;
      timer ??= setInterval(newWork(renew), LIVE_LEASE_RENEW_MS);
      timer.unref?.();
      return true;
    },
    async release() {
      await bounded(() => store.release(LIVE_LEASE_NAME, holder), "release");
      stopRenewing();
    },
    async leaveSoon() {
      stopRenewing();
      try {
        await bounded(() => store.renew(LIVE_LEASE_NAME, holder, EXIT_TTL_MS), "exit");
      } catch (err) {
        // It then runs out by itself, LIVE_LEASE_TTL_MS after the last renewal.
        logDbFailure("[HANDOVER] live lease not shortened at exit", err);
        captureDbFailure("[HANDOVER] live lease not shortened at exit", err, {
          tags: { scope: "handover.lease" },
        });
      }
    },
    async wasOurs() {
      return (await bounded(read, "read"))?.holderId === holder;
    },
    async heldBySomeone() {
      return (await bounded(read, "read"))?.current === true;
    },
  };
}
