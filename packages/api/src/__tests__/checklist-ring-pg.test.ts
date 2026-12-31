/**
 * The checklist's notifications on a real Postgres, one test per promise made about
 * them: at the time set and in the person's zone, across daylight saving and travel,
 * once with two servers, never for a finished, deleted or moved item, quiet hours,
 * one summary, late once, never at midnight, in their language.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const push = vi.hoisted(() =>
  vi.fn(
    async (
      ..._args: unknown[]
    ): Promise<{ status: string; reason?: string; dispatchedAt: Date | null }> => ({
      status: "sent",
      dispatchedAt: null,
    }),
  ),
);
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));

import { prisma } from "../db.js";
import { addItem, changeItem, deleteItem, remindLater } from "../pim/checklist/items.js";
import { ringUser } from "../pim/checklist/ring.js";
import { reanchorZone } from "../pim/checklist/zone.js";

const at = (iso: string) => new Date(iso);
const minutes = (from: Date, n: number) => new Date(from.getTime() + n * 60_000);
type Pushed = { title: string; body: string; url: string; taskId?: string; userSet?: boolean };
const pushed = () => push.mock.calls.map((c) => c[1] as Pushed);

describe.skipIf(!PG_URL)("checklist notifications", () => {
  const users: string[] = [];
  async function user(config: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    await prisma.automationConfig.create({ data: { userId: id, ...config } });
    return id;
  }
  const add = async (
    userId: string,
    date: string,
    time: string | null,
    now: Date,
    title = "Send the quote",
  ) => {
    const item = await addItem(userId, { title, due: { date, time } }, now);
    if (!item) throw new Error("not added");
    return item;
  };
  const bells = (userId: string) =>
    prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

  beforeEach(() => {
    vi.stubEnv("CHECKLIST_ENABLED", "on");
    push.mockClear();
    push.mockResolvedValue({ status: "sent", dispatchedAt: null });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  // Seoul is UTC+9: 15:00 there is 06:00 UTC.
  const MORNING = at("2027-01-05T00:00:00Z");
  const DUE = at("2027-01-05T06:00:00Z");

  it("rings at the time set, in the person's zone, and opens that item", async () => {
    const id = await user({ timezone: "Asia/Seoul", notificationLanguage: "ko" });
    const item = await add(id, "2027-01-05", "15:00", MORNING);
    expect(item.remindAt).toBe(DUE.toISOString());
    expect(await ringUser(id, new Date(DUE.getTime() - 1))).toBe(false);
    expect(await ringUser(id, DUE)).toBe(true);
    expect(pushed()).toEqual([
      expect.objectContaining({
        title: "Send the quote",
        body: "오후 3:00, 지금 할 시간이에요",
        url: `/today/checklist?item=${item.id}`,
        taskId: item.id,
        userSet: true,
      }),
    ]);
    expect(push.mock.calls[0].slice(2)).toEqual(["task_due", { bucket: "interrupt" }]);
  });

  it.each([
    // Los Angeles: clocks go forward on 2027-03-14 and back on 2027-11-07.
    ["the day before spring forward", "2027-03-13", "09:00", "2027-03-13T17:00:00.000Z"],
    ["the day of spring forward", "2027-03-14", "09:00", "2027-03-14T16:00:00.000Z"],
    ["a time the clocks skip", "2027-03-14", "02:30", "2027-03-14T10:30:00.000Z"],
    ["the day clocks go back", "2027-11-07", "09:00", "2027-11-07T17:00:00.000Z"],
  ])("keeps the wall clock across daylight saving: %s", async (_n, date, time, instant) => {
    const id = await user({ timezone: "America/Los_Angeles" });
    const item = await add(id, date, time, at("2027-01-01T00:00:00Z"));
    expect(item.remindAt).toBe(instant);
    expect(item.due).toEqual({ date, time });
    expect(await ringUser(id, new Date(at(instant).getTime() - 1))).toBe(false);
    expect(await ringUser(id, at(instant))).toBe(true);
    expect(await ringUser(id, minutes(at(instant), 1))).toBe(false);
  });

  it("travels: nine in the morning is nine where the person is, and rings once", async () => {
    const id = await user({ timezone: "Asia/Seoul" });
    const item = await add(id, "2027-01-06", "09:00", MORNING);
    await prisma.automationConfig.update({
      where: { userId: id },
      data: { timezone: "Europe/Berlin" },
    });
    expect(await reanchorZone({ userId: id })).toBe(1);
    expect(await reanchorZone({ userId: id })).toBe(0);
    // Nine in Seoul has passed; nine in Berlin is 08:00 UTC.
    expect(await ringUser(id, at("2027-01-06T00:00:00Z"))).toBe(false);
    expect(await ringUser(id, at("2027-01-06T08:00:00Z"))).toBe(true);
    // On to New York: nine comes again there, the notification does not.
    await prisma.automationConfig.update({
      where: { userId: id },
      data: { timezone: "America/New_York" },
    });
    await reanchorZone({ userId: id });
    expect(await ringUser(id, at("2027-01-06T14:00:00Z"))).toBe(false);
    expect(pushed()).toHaveLength(1);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: item.id } })).dueLocal).toBe(
      "2027-01-06T09:00",
    );
  });

  it("rings once with two servers sweeping at the same moment, and after a restart", async () => {
    const id = await user();
    for (let i = 0; i < 6; i++) await add(id, "2027-01-05", "15:00", MORNING, `Item ${i}`);
    const rang = await Promise.all(Array.from({ length: 8 }, () => ringUser(id, DUE)));
    expect(rang.filter(Boolean)).toHaveLength(1);
    expect(await ringUser(id, minutes(DUE, 1))).toBe(false);
    expect(push).toHaveBeenCalledTimes(1);
    expect(await bells(id)).toHaveLength(1);
  });

  it("waits for another server's lock and then finds nothing left", async () => {
    const id = await user();
    const item = await add(id, "2027-01-05", "15:00", MORNING);
    const other = new PrismaClient();
    let second: Promise<boolean> | undefined;
    await other.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Task" WHERE "id" = ${item.id} FOR UPDATE`;
      second = ringUser(id, DUE);
      await new Promise((r) => setTimeout(r, 300));
      expect(push).not.toHaveBeenCalled();
      // The other server's claim, or the person finishing it on another device.
      await tx.task.update({ where: { id: item.id }, data: { status: "DONE" } });
    });
    expect(await second).toBe(false);
    expect(push).not.toHaveBeenCalled();
    await other.$disconnect();
  });

  it("never rings for a finished or deleted item", async () => {
    const id = await user();
    const done = await add(id, "2027-01-05", "15:00", MORNING);
    const gone = await add(id, "2027-01-05", "15:00", MORNING, "Book the room");
    await changeItem(id, done.id, { state: "done" }, MORNING);
    expect(await deleteItem(id, gone.id)).toBe(true);
    expect(await ringUser(id, DUE)).toBe(false);
    // Put back after its time: overdue in the list, silent.
    const back = await changeItem(id, done.id, { state: "todo" }, minutes(DUE, 10));
    expect(back).toMatchObject({ state: "todo", overdue: true, remindAt: null });
    expect(await ringUser(id, minutes(DUE, 11))).toBe(false);
  });

  it("still rings for an item ticked off and put back before its time", async () => {
    const id = await user();
    const item = await add(id, "2027-01-05", "15:00", MORNING);
    await changeItem(id, item.id, { state: "done" }, MORNING);
    await changeItem(id, item.id, { state: "doing" }, minutes(MORNING, 1));
    expect(await ringUser(id, DUE)).toBe(true);
  });

  it("moves with the item, and rings again only for the new time", async () => {
    const id = await user();
    const item = await add(id, "2027-01-05", "15:00", MORNING);
    await changeItem(id, item.id, { due: { date: "2027-01-05", time: "17:00" } }, MORNING);
    expect(await ringUser(id, DUE)).toBe(false);
    expect(await ringUser(id, minutes(DUE, 120))).toBe(true);
    await changeItem(
      id,
      item.id,
      { due: { date: "2027-01-06", time: "10:00" } },
      minutes(DUE, 121),
    );
    expect(await ringUser(id, minutes(DUE, 122))).toBe(false);
    expect(await ringUser(id, at("2027-01-06T01:00:00Z"))).toBe(true);
    expect(push).toHaveBeenCalledTimes(2);
    // Taking the time away silences it.
    const other = await add(id, "2027-01-07", "10:00", MORNING);
    await changeItem(id, other.id, { due: null }, MORNING);
    expect(await ringUser(id, at("2027-01-07T01:00:00Z"))).toBe(false);
  });

  it("sends one summary for several due at the same time", async () => {
    const id = await user({ notificationLanguage: "en" });
    for (const title of ["Send the quote", "Call the bank", "Pay rent", "Book the room"]) {
      await add(id, "2027-01-05", "15:00", MORNING, title);
    }
    expect(await ringUser(id, DUE)).toBe(true);
    const [only, ...rest] = pushed();
    expect(rest).toEqual([]);
    expect(only.title).toBe("4 things to do now");
    expect(only.body).toMatch(/ \+1$/);
    expect(only).toMatchObject({ url: "/today/checklist" });
    expect(only.taskId).toBeUndefined();
  });

  it("holds it in quiet hours and rings once when they end", async () => {
    const id = await user({ quietHoursStart: "22:00", quietHoursEnd: "08:00" });
    const item = await add(id, "2027-01-05", "23:30", MORNING);
    expect(item.quietUntil).toBe("08:00");
    const due = at("2027-01-05T14:30:00Z");
    expect(await ringUser(id, due)).toBe(false);
    expect(await ringUser(id, minutes(due, 300))).toBe(false);
    expect(await bells(id)).toHaveLength(0);
    const eight = at("2027-01-05T23:00:00Z");
    expect(await ringUser(id, eight)).toBe(true);
    expect(pushed()[0].body).toMatch(/yesterday|어제/);
    expect(await ringUser(id, minutes(eight, 1))).toBe(false);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("rings late once within the hour, and past it only shows as overdue", async () => {
    const id = await user({ notificationLanguage: "en" });
    await add(id, "2027-01-05", "15:00", MORNING);
    expect(await ringUser(id, minutes(DUE, 59))).toBe(true);
    expect(pushed()[0].body).toMatch(/^This was for 3:00/);
    expect(await ringUser(id, minutes(DUE, 60))).toBe(false);

    const later = await user();
    const missed = await add(later, "2027-01-05", "15:00", MORNING);
    push.mockClear();
    expect(await ringUser(later, minutes(DUE, 61))).toBe(false);
    expect(await ringUser(later, minutes(DUE, 62))).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(await bells(later)).toHaveLength(0);
    const shown = await changeItem(later, missed.id, {}, minutes(DUE, 63));
    expect(shown).toMatchObject({ overdue: true, remindAt: null });
  });

  it("never rings for a whole-day item, which is overdue only when its day is over", async () => {
    const id = await user();
    const item = await add(id, "2027-01-05", null, MORNING);
    expect(item).toMatchObject({ remindAt: null, dueToday: true, overdue: false });
    for (const hour of [15, 24, 30, 48]) {
      expect(await ringUser(id, minutes(at("2027-01-04T00:00:00Z"), hour * 60))).toBe(false);
    }
    const evening = await changeItem(id, item.id, {}, at("2027-01-05T14:58:00Z"));
    expect(evening?.overdue).toBe(false);
    const midnight = await changeItem(id, item.id, {}, at("2027-01-05T15:00:00Z"));
    expect(midnight?.overdue).toBe(true);
  });

  it("never rings for a task from before the checklist or made without it", async () => {
    const id = await user();
    await prisma.task.create({ data: { userId: id, title: "Old", dueDate: DUE } });
    expect(await ringUser(id, DUE)).toBe(false);
  });

  it("Later rings again in an hour, or tomorrow at the item's own time", async () => {
    const id = await user({ notificationLanguage: "en" });
    const item = await add(id, "2027-01-05", "15:00", MORNING);
    await ringUser(id, DUE);
    await remindLater(id, item.id, "hour", minutes(DUE, 5), true);
    // Tapped twice, or on a second device: the first answer stands.
    await remindLater(id, item.id, "tomorrow", minutes(DUE, 6), true);
    expect(await ringUser(id, minutes(DUE, 64))).toBe(false);
    expect(await ringUser(id, minutes(DUE, 65))).toBe(true);
    expect(pushed()[1].body).toBe("You asked to be reminded again");
    const next = await remindLater(id, item.id, "tomorrow", minutes(DUE, 70), true);
    expect(next?.remindAt).toBe("2027-01-06T06:00:00.000Z");
    expect(next?.due).toEqual({ date: "2027-01-05", time: "15:00" });
    await changeItem(id, item.id, { state: "done" }, minutes(DUE, 80));
    expect(await remindLater(id, item.id, "hour", minutes(DUE, 81))).toBeNull();
    expect(await ringUser(id, at("2027-01-06T06:00:00Z"))).toBe(false);
  });

  it("gives the time back when the rate limit refuses, and says it once in the end", async () => {
    const id = await user();
    const item = await add(id, "2027-01-05", "15:00", MORNING);
    push.mockResolvedValueOnce({ status: "skipped", reason: "rate_limited", dispatchedAt: null });
    expect(await ringUser(id, DUE)).toBe(false);
    expect(await bells(id)).toHaveLength(0);
    expect(await ringUser(id, minutes(DUE, 1))).toBe(true);
    const [bell, ...rest] = await bells(id);
    expect(rest).toEqual([]);
    expect(bell).toMatchObject({ type: "task", dedupeKey: `task:${item.id}:${DUE.toISOString()}` });
    // Finishing it settles the bell too.
    await changeItem(id, item.id, { state: "done" }, minutes(DUE, 2));
    expect((await bells(id))[0].isRead).toBe(true);
  });

  it("does not touch another user's item", async () => {
    const [mine, other] = [await user(), await user()];
    const item = await add(mine, "2027-01-05", "15:00", MORNING);
    expect(await changeItem(other, item.id, { state: "done" }, MORNING)).toBeNull();
    expect(await deleteItem(other, item.id)).toBe(false);
    expect(await remindLater(other, item.id, "hour", MORNING)).toBeNull();
    expect(await ringUser(other, DUE)).toBe(false);
    expect(await ringUser(mine, DUE)).toBe(true);
  });
});
