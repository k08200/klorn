import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Today's QUEUE block against real Postgres: which mail the window and the
// aged-out exclusion keep. The null cases are the point: QUEUE also holds mail
// with no AttentionItem, and an item closed by the user has no resolvedReason.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { pageEmailIdsInLane, pageThreadsInLane } from "../judge/email-lanes.js";
import { TODAY_QUEUE_WINDOW_DAYS, todayQueueCutoff } from "../judge/today-push-window.js";

const describePg = url ? describe : describe.skip;
const DAY = 86_400_000;
const createdUsers: string[] = [];

afterAll(async () => {
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
  await prisma.$disconnect();
});

type Item = { status: "OPEN" | "RESOLVED"; resolvedReason?: string } | null;

async function queueMail(userId: string, name: string, ageDays: number, item: Item) {
  const mail = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: `g-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      from: "Sarah Kim <sarah@acme.example>",
      to: "me@test.local",
      subject: name,
      labels: ["INBOX"],
      receivedAt: new Date(Date.now() - ageDays * DAY),
    },
  });
  if (item) {
    await prisma.attentionItem.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: mail.id,
        type: "REPLY_NEEDED",
        title: name,
        tier: "QUEUE",
        ...item,
      },
    });
  }
  return [mail.id, name] as const;
}

describePg("Today's QUEUE block against real Postgres", () => {
  it("keeps recent mail that did not age out; the lane itself keeps everything", async () => {
    const user = await prisma.user.create({
      data: { email: `queue-${randomUUID()}@test.local`, name: "t", emailVerified: true },
    });
    createdUsers.push(user.id);
    const names = new Map([
      await queueMail(user.id, "open", 1, { status: "OPEN" }),
      await queueMail(user.id, "not judged yet", 1, null),
      await queueMail(user.id, "closed by the user", 1, { status: "RESOLVED" }),
      await queueMail(user.id, "aged out", 1, {
        status: "RESOLVED",
        resolvedReason: "aging:queue",
      }),
      await queueMail(user.id, "old", TODAY_QUEUE_WINDOW_DAYS + 1, { status: "OPEN" }),
    ]);
    const lane = {
      userId: user.id,
      lane: "QUEUE" as const,
      scope: { kind: "all" as const },
      skip: 0,
      take: 50,
    };
    const today = { ...lane, receivedSince: todayQueueCutoff(new Date()), hideAgedOut: true };
    const listed = (ids: string[]) => ids.map((id) => names.get(id)).sort();
    const kept = ["closed by the user", "not judged yet", "open"];

    const threads = await pageThreadsInLane(today);
    expect(listed(threads.rows.map((r) => r.id))).toEqual(kept);
    expect(threads.total).toBe(3);
    const flat = await pageEmailIdsInLane(today);
    expect(listed(flat.ids)).toEqual(kept);
    expect((await pageThreadsInLane(lane)).total).toBe(5);
  });
});
