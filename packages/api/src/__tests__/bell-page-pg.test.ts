/**
 * Real-Postgres proof of notify/bell-page.ts: an unchanged bell is not sent
 * again, and whatever changes a row, or which rows there are, shows at once.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import {
  clearNotifications,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../background.js";
import { prisma } from "../db.js";

const describePg = url ? describe : describe.skip;
const users = [randomUUID(), randomUUID()];
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const add = (title: string, minutes: number, over: object = {}) =>
  prisma.notification.create({
    data: {
      userId: users[0],
      type: "email",
      title,
      message: "안녕하세요",
      createdAt: minutesAgo(minutes),
      ...over,
    },
  });

describePg("the bell (Postgres)", () => {
  beforeAll(async () => {
    for (const id of users) await prisma.user.create({ data: { id, email: `${id}@example.com` } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await prisma.notification.deleteMany({ where: { userId: { in: users } } });
  });

  /** The titles, and how many rows with text the database sent for them. */
  async function read(options?: Parameters<typeof getNotifications>[1], userId = users[0]) {
    const query = vi.spyOn(prisma, "$queryRaw");
    const titles = (await getNotifications(userId, options)).map(({ title }) => title);
    const answer = (await query.mock.results[0]?.value) as { id: string | null }[];
    query.mockRestore();
    return { titles, sent: answer.filter(({ id }) => id).length };
  }

  it("sends the rows once, newest first, as the API shows them", async () => {
    expect(await read()).toEqual({ titles: [], sent: 0 });
    const { id, createdAt } = await add("old", 5, { link: "/mail/1" });
    await add("new", 1);
    await add("claim", 1, { type: "claim" });
    await add("cleared", 1, { clearedAt: new Date() });
    expect(await read()).toEqual({ titles: ["new", "old"], sent: 2 });
    expect(await read()).toEqual({ titles: ["new", "old"], sent: 0 });
    expect(await read({ limit: 1 })).toEqual({ titles: ["new"], sent: 1 });
    expect((await getNotifications(users[0]))[1]).toEqual({
      id,
      type: "email",
      title: "old",
      message: "안녕하세요",
      isRead: false,
      link: "/mail/1",
      conversationId: null,
      sourceEmailId: null,
      pendingActionId: null,
      pendingActionStatus: null,
      createdAt: createdAt.toISOString(),
    });
    expect(await read({}, users[1])).toEqual({ titles: [], sent: 0 });
  });

  it("shows every change at once", async () => {
    const { id } = await add("a", 3);
    const other = await add("b", 2);
    await read();
    await read({ unreadOnly: true });

    await markNotificationRead(users[0], id);
    expect((await getNotifications(users[0])).map(({ isRead }) => isRead)).toEqual([false, true]);
    expect((await read({ unreadOnly: true })).titles).toEqual(["b"]);

    await prisma.notification.update({ where: { id }, data: { title: "a failed" } });
    expect((await read()).titles).toEqual(["b", "a failed"]);

    await prisma.notification.delete({ where: { id: other.id } });
    expect((await read()).titles).toEqual(["a failed"]);

    await add("c", 1);
    expect((await read()).titles).toEqual(["c", "a failed"]);
    await markAllNotificationsRead(users[0]);
    expect((await read({ unreadOnly: true })).titles).toEqual([]);
    await clearNotifications(users[0]);
    expect((await read()).titles).toEqual([]);
  });

  it("shows the answer to a proposal at once", async () => {
    const chat = await prisma.conversation.create({ data: { userId: users[0] } });
    const message = await prisma.message.create({
      data: { conversationId: chat.id, role: "ASSISTANT", content: "Send it?" },
    });
    const action = await prisma.pendingAction.create({
      data: {
        userId: users[0],
        conversationId: chat.id,
        messageId: message.id,
        toolName: "send_email",
        toolArgs: {},
      },
    });
    await add("proposal", 1, { pendingActionId: action.id });
    const status = async () => (await getNotifications(users[0]))[0]?.pendingActionStatus;
    expect(await status()).toBe("PENDING");
    await prisma.pendingAction.update({ where: { id: action.id }, data: { status: "REJECTED" } });
    expect(await status()).toBe("REJECTED");
  });
});
