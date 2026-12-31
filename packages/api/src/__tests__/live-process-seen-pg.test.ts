import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sign of the live process as a second one reads it, on real Postgres.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { prisma } = await import("../db.js");
const { createPrismaLeaseStore } = await import("../scheduler-lease-store.js");
const { createLiveLease, liveProcessSeen, LIVE_LEASE_NAME } = await import(
  "../handover/live-lease.js"
);

const describePg = url ? describe : describe.skip;
const waits = { everyMs: 50, atMostMs: 300 };
const seen = () => liveProcessSeen(undefined, waits);

describePg("the live process as a second one sees it", () => {
  const lease = createLiveLease({ onLost: () => {}, holder: "api:first" });
  const clear = () => prisma.schedulerLease.deleteMany({ where: { name: LIVE_LEASE_NAME } });
  beforeEach(clear);
  afterEach(clear);
  afterAll(() => prisma.$disconnect());

  it("is not there in a database without one", async () => {
    expect(await seen()).toBe(false);
  });

  it("is not there while the row stands still, and is once it is renewed", async () => {
    expect(await lease.claim()).toBe(true);
    expect(await seen()).toBe(false);
    const looking = seen();
    setTimeout(
      () => void createPrismaLeaseStore().renew(LIVE_LEASE_NAME, "api:first", 120_000),
      100,
    );
    expect(await looking).toBe(true);
  });

  it("is not there once it gave the work up", async () => {
    await lease.claim();
    await lease.release();
    expect(await seen()).toBe(false);
  });
});
