import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// One unattended reply per conversation per 24h (epic #1844, PR1b), against a
// real Postgres: the slot is a create (unique on userId + dedupeKey) or, for a
// row older than the window, a conditional UPDATE that Postgres re-checks
// after a concurrent update commits. Concurrent claimers on the same thread
// must leave exactly one winner, in both cases. The mocked unit tests
// (unattended-thread-slot.test.ts) pin the queries; this pins the semantics.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import {
  claimThreadSlot,
  releaseThreadSlotForEmail,
  THREAD_SLOT_WINDOW_MS,
  threadSlotKey,
} from "../agentcore/unattended-thread-slot.js";
import { prisma } from "../db.js";

const describePg = url ? describe : describe.skip;
const RACERS = 10;

describePg("thread slot under concurrent claims (real Postgres)", () => {
  const userIds: string[] = [];
  let userId = "";

  beforeEach(async () => {
    const user = await prisma.user.create({ data: { email: `slot-${randomUUID()}@test.local` } });
    userId = user.id;
    userIds.push(userId);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  const race = (now: Date) =>
    Promise.all(
      Array.from({ length: RACERS }, () =>
        claimThreadSlot(userId, { threadId: "t-race", linkedInboxAccountId: null }, now),
      ),
    );

  it("a free thread: exactly one claimer wins", async () => {
    const results = await race(new Date());
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(results.filter((r) => r === "held")).toHaveLength(RACERS - 1);
  });

  it("a thread whose last reply is past the window: exactly one claimer re-takes it", async () => {
    const now = new Date();
    expect(
      await claimThreadSlot(userId, { threadId: "t-race", linkedInboxAccountId: null }, now),
    ).toBe("claimed");
    await prisma.notification.updateMany({
      where: { userId, dedupeKey: threadSlotKey(null, "t-race") },
      data: { createdAt: new Date(now.getTime() - THREAD_SLOT_WINDOW_MS - 60_000) },
    });
    const results = await race(new Date());
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(await prisma.notification.count({ where: { userId } })).toBe(1);
  });

  it("a give-back removes only the claim made at that instant", async () => {
    const email = await prisma.emailMessage.create({
      data: {
        userId,
        gmailId: `g-${randomUUID()}`,
        threadId: "t-race",
        from: "a@example.com",
        to: "me@example.com",
        subject: "s",
        receivedAt: new Date(),
      },
    });
    const claimedAt = new Date();
    expect(
      await claimThreadSlot(userId, { threadId: "t-race", linkedInboxAccountId: null }, claimedAt),
    ).toBe("claimed");
    await releaseThreadSlotForEmail(userId, email.id, new Date(claimedAt.getTime() + 1));
    expect(await prisma.notification.count({ where: { userId } })).toBe(1);
    await releaseThreadSlotForEmail(userId, email.id, claimedAt);
    expect(await prisma.notification.count({ where: { userId } })).toBe(0);
  });
});
