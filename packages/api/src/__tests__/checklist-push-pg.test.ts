/**
 * A checklist item from the route that adds it to the browser's push and the button
 * on it, with the real push gates and a real Postgres. Only the push service itself
 * is a stub.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import type { ChecklistItemResponse, ChecklistResponse } from "@klorn/contract";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const API = "https://api.klorn.test";
const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.VAPID_PUBLIC_KEY = "test-public-key";
  process.env.VAPID_PRIVATE_KEY = "test-private-key";
  process.env.PUSH_RECEIPT_BASE_URL = "https://api.klorn.test";
  return value;
});
const webPush = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({})));
vi.mock("web-push", () => ({ setVapidDetails: vi.fn(), sendNotification: webPush }));
vi.mock("../notify/is-safe-push-endpoint.js", () => ({ isSafePushEndpoint: () => true }));
vi.mock("../notify/push-origin-allowlist.js", () => ({ isAllowedPushOrigin: () => true }));

import { registerDevice, signToken } from "../auth.js";
import { prisma } from "../db.js";
import { mintPushLaterToken } from "../notify/push-later-token.js";
import { mintPushTaskToken } from "../notify/push-task-token.js";
import { ringUser } from "../pim/checklist/ring.js";
import { startReminderScheduler, stopReminderScheduler } from "../pim/reminder-scheduler.js";
import { checklistRoutes } from "../routes/checklist.js";
import { notificationRoutes } from "../routes/notifications.js";

const ZONE = "Asia/Seoul";
const local = (at: Date) => {
  const text = new Date(at.getTime() + 9 * 3_600_000).toISOString();
  return { date: text.slice(0, 10), time: text.slice(11, 16) };
};
type Web = Record<string, unknown> & { taskActions: { action: string; title: string }[] };
const sent = () => webPush.mock.calls.map((c) => JSON.parse(c[1] as string) as Web);

describe.skipIf(!PG_URL)("a checklist item, end to end", () => {
  const users: string[] = [];
  let app: FastifyInstance;

  async function user(config: Record<string, unknown> = {}) {
    const id = randomUUID();
    users.push(id);
    const { email } = await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    await prisma.automationConfig.create({ data: { userId: id, timezone: ZONE, ...config } });
    await prisma.pushSubscription.create({
      data: { userId: id, endpoint: `https://push.example/${id}`, p256dh: "p", auth: "a" },
    });
    const token = signToken({ userId: id, email });
    await registerDevice(id, token, {});
    const headers = { authorization: `Bearer ${token}` };
    const call = async (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      url: string,
      payload?: object,
    ) => app.inject({ method, url: `/api/checklist${url}`, headers, payload });
    return { id, call };
  }
  const button = (token: string, action: string) =>
    app.inject({
      method: "POST",
      url: "/api/notifications/push/task",
      payload: { token, action },
    });

  beforeAll(async () => {
    vi.stubEnv("CHECKLIST_ENABLED", "on");
    app = Fastify();
    await app.register(checklistRoutes, { prefix: "/api/checklist" });
    await app.register(notificationRoutes, { prefix: "/api/notifications" });
    await app.ready();
  });
  afterEach(() => webPush.mockClear());
  afterAll(async () => {
    vi.unstubAllEnvs();
    await app.close();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  /** An item for the next full minute, rung at that minute. */
  async function rung(config: Record<string, unknown> = {}, title = "Send the quote") {
    const who = await user(config);
    const due = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 60_000);
    const res = await who.call("POST", "", { title, due: local(due) });
    expect(res.statusCode).toBe(200);
    const { item } = res.json() as ChecklistItemResponse;
    const rang = await ringUser(who.id, due);
    return { ...who, item, due, rang };
  }
  const row = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });

  it("reaches the browser with its buttons in the notification language", async () => {
    const { item, rang } = await rung({ notificationLanguage: "ko" });
    expect(rang).toBe(true);
    const [body, ...rest] = sent();
    expect(rest).toEqual([]);
    expect(body).toMatchObject({
      title: "Send the quote",
      url: `/today/checklist?item=${item.id}`,
      taskUrl: `${API}/api/notifications/push/task`,
      taskActions: [
        { action: "task-done", title: "끝냈어요" },
        { action: "task-hour", title: "1시간 뒤" },
        { action: "task-tomorrow", title: "내일" },
      ],
    });
    expect(body).not.toHaveProperty("actions");
  });

  it("is not held by words that look like an advertisement, nor by a meeting", async () => {
    const who = await user({ focusWindowEnabled: true });
    await prisma.calendarEvent.create({
      data: {
        userId: who.id,
        title: "Weekly",
        startTime: new Date(Date.now() - 3_600_000),
        endTime: new Date(Date.now() + 3_600_000),
      },
    });
    const due = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 60_000);
    await who.call("POST", "", { title: "Unsubscribe from the sale newsletter", due: local(due) });
    expect(await ringUser(who.id, due)).toBe(true);
    expect(sent()).toHaveLength(1);
  });

  it("stays silent with the Task due switch off, and is still in the bell", async () => {
    const { id } = await rung({ notifyTaskDue: false });
    expect(sent()).toEqual([]);
    expect(await prisma.notification.count({ where: { userId: id } })).toBe(1);
  });

  it("Done on the notification finishes the item, once or twice", async () => {
    const { item } = await rung();
    const token = sent()[0].taskToken as string;
    expect((await button(token, "task-done")).statusCode).toBe(200);
    const first = await row(item.id);
    expect(first.status).toBe("DONE");
    expect((await button(token, "task-done")).statusCode).toBe(200);
    expect((await row(item.id)).doneAt).toEqual(first.doneAt);
    // A finished item is not brought back by the other buttons.
    expect((await button(token, "task-hour")).statusCode).toBe(404);
    expect((await row(item.id)).remindAt).toBeNull();
  });

  it("In 1 hour and Tomorrow set the next time, and do not undo a new one", async () => {
    const { item, due, call } = await rung();
    const token = sent()[0].taskToken as string;
    const before = Date.now();
    expect((await button(token, "task-hour")).statusCode).toBe(200);
    const hour = (await row(item.id)).remindAt as Date;
    expect(hour.getTime() - before).toBeGreaterThanOrEqual(3_599_000);
    expect(hour.getTime() - before).toBeLessThan(3_630_000);
    // Moved in the app meanwhile; the old notification is still on another device.
    const moved = new Date(due.getTime() + 3 * 86_400_000);
    await call("PATCH", `/${item.id}`, { due: local(moved) });
    await button(token, "task-tomorrow");
    expect((await row(item.id)).remindAt).toEqual(moved);
  });

  it("refuses other tokens, other actions and a closed feature", async () => {
    const { id, item } = await rung();
    const token = mintPushTaskToken(id, item.id);
    expect((await button("nonsense", "task-done")).statusCode).toBe(401);
    expect((await button(mintPushLaterToken(id, item.id), "task-done")).statusCode).toBe(401);
    expect((await button(token, "delete")).statusCode).toBe(400);
    expect((await button(mintPushTaskToken("someone-else", item.id), "task-done")).statusCode).toBe(
      404,
    );
    vi.stubEnv("CHECKLIST_ENABLED", "off");
    expect((await button(token, "task-done")).statusCode).toBe(404);
    vi.stubEnv("CHECKLIST_ENABLED", "on");
    expect((await row(item.id)).status).toBe("TODO");
  });

  it("answers for its own user only, checks what it is given, and 404s while off", async () => {
    const [mine, other] = [await user(), await user()];
    const { item } = (
      await mine.call("POST", "", { title: "  Book the room ", area: "work" })
    ).json() as ChecklistItemResponse;
    expect(item).toMatchObject({ title: "Book the room", area: "work", due: null });
    for (const due of [
      { date: "2027-02-30", time: null },
      { date: "2027-02-01", time: "25:00" },
      { date: "tomorrow", time: null },
    ]) {
      expect((await mine.call("POST", "", { title: "x", due })).statusCode).toBe(400);
    }
    expect((await mine.call("POST", "", { title: "   " })).statusCode).toBe(400);
    expect((await other.call("PATCH", `/${item.id}`, { state: "done" })).statusCode).toBe(404);
    expect((await other.call("DELETE", `/${item.id}`)).statusCode).toBe(404);
    expect((await other.call("POST", `/${item.id}/later`, { when: "hour" })).statusCode).toBe(404);
    const list = (await mine.call("GET", "")).json() as ChecklistResponse;
    expect(list.items.map((i) => i.id)).toEqual([item.id]);
    expect(list.timeZone).toBe(ZONE);
    expect((await app.inject({ method: "GET", url: "/api/checklist" })).statusCode).toBe(401);
    expect((await mine.call("DELETE", `/${item.id}`)).statusCode).toBe(204);
    vi.stubEnv("CHECKLIST_ENABLED", "off");
    expect((await mine.call("GET", "")).statusCode).toBe(404);
    vi.stubEnv("CHECKLIST_ENABLED", "on");
  });

  it("the running scheduler rings on the second, not at its next pass", async () => {
    const who = await user();
    const { item } = (
      await who.call("POST", "", { title: "Soon", due: local(new Date(Date.now() + 86_400_000)) })
    ).json() as ChecklistItemResponse;
    const at = new Date(Date.now() + 1500);
    await prisma.task.update({ where: { id: item.id }, data: { remindAt: at } });
    let rangAt = 0;
    webPush.mockImplementation(async () => {
      rangAt ||= Date.now();
      return {};
    });
    startReminderScheduler();
    await vi.waitFor(() => expect(rangAt).toBeGreaterThan(0), { timeout: 8000, interval: 50 });
    stopReminderScheduler();
    expect(rangAt).toBeGreaterThanOrEqual(at.getTime());
    expect(rangAt - at.getTime()).toBeLessThan(2000);
  });
});
