import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// The "choose who Klorn may reply to" notice is posted once per user, ever
// (epic #1844), against a real Postgres. The auto-mode sweep asks on every tick
// while nobody is approved, and the row itself is the memory of having asked.
// "Clear all" deletes ordinary bell rows older than 7 days, so it would have
// deleted that memory and the next tick would have posted the notice again.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { clearNotifications, getNotifications } from "../background.js";
import { prisma } from "../db.js";
import {
  announceConsentRolloutOnce,
  CONSENT_ROLLOUT_DEDUPE_KEY,
} from "../notify/autonomy-notices.js";

const describePg = url ? describe : describe.skip;
const DAY = 24 * 60 * 60 * 1000;

describePg("the consent rollout notice (real Postgres)", () => {
  const userIds: string[] = [];
  let userId = "";

  beforeEach(async () => {
    // Someone who can act on it: a plan with auto-reply and a connected inbox.
    const email = `notice-${randomUUID()}@test.local`;
    const user = await prisma.user.create({ data: { email, plan: "PRO" } });
    userId = user.id;
    userIds.push(userId);
    await prisma.userToken.create({
      data: {
        userId,
        provider: "google",
        accessToken: "enc",
        refreshToken: "enc",
        googleEmail: email,
      },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  const rows = () =>
    prisma.notification.findMany({ where: { userId, dedupeKey: CONSENT_ROLLOUT_DEDUPE_KEY } });

  it("is posted once, even by overlapping ticks", async () => {
    await Promise.all(Array.from({ length: 5 }, () => announceConsentRolloutOnce(userId)));
    expect(await rows()).toHaveLength(1);
    expect(await getNotifications(userId)).toHaveLength(1);
  });

  it("never comes back after the user clears the bell, at any age", async () => {
    await announceConsentRolloutOnce(userId);
    const [posted] = await rows();
    for (const age of [0, 8 * DAY, 60 * DAY]) {
      await prisma.notification.updateMany({
        where: { userId },
        data: { createdAt: new Date(Date.now() - age) },
      });
      await clearNotifications(userId);
      await announceConsentRolloutOnce(userId);
      const kept = await rows();
      expect(kept.map((row) => row.id)).toEqual([posted?.id]);
      // Not marked cleared, so the 30-day log retention never deletes it.
      expect(kept[0]?.clearedAt).toBeNull();
      expect(await getNotifications(userId)).toHaveLength(0);
    }
  });
});
