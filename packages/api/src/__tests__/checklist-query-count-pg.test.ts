/**
 * What the checklist asks of the database by itself, counted on a real Postgres:
 * with nothing due, one query for everybody, and none where the clock alone says so.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PG_URL = process.env.KLORN_TEST_PG_URL;
const { asked, push } = vi.hoisted(() => ({
  asked: [] as string[],
  push: vi.fn(async (..._args: unknown[]) => ({ status: "sent", reason: "" })),
}));
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({
    datasources: { db: { url: process.env.KLORN_TEST_PG_URL ?? "postgresql://unset" } },
    log: [{ emit: "event", level: "query" }],
  });
  prisma.$on("query", (event) => asked.push(event.query));
  return { prisma, db: prisma };
});

import { prisma } from "../db.js";
import { addItem, listChecklist } from "../pim/checklist/items.js";
import { resetMorningMemoryForTests, sendChecklistMornings } from "../pim/checklist/morning.js";
import { ringDueItems } from "../pim/checklist/ring.js";
import { zoneChanged } from "../pim/checklist/zone.js";

const MORNING = new Date("2027-01-05T00:30:00Z"); // 09:30 in Seoul
const DUE = new Date("2027-01-05T06:00:00Z"); // 15:00 there
const after = (from: Date, seconds: number) => new Date(from.getTime() + seconds * 1000);

describe.skipIf(!PG_URL)("what the checklist asks of the database", () => {
  const users: string[] = [];
  async function user(config: Record<string, unknown> = {}) {
    const id = randomUUID();
    users.push(id);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", users.join(","));
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    return prisma.automationConfig.create({
      data: { userId: id, timezone: "Asia/Seoul", dailyBriefing: false, ...config },
    });
  }
  const today = (userId: string, time: string | null) =>
    addItem(userId, { title: "Send the quote", due: { date: "2027-01-05", time } }, MORNING);
  /** The statements `run` sent. */
  async function count(run: () => Promise<unknown>): Promise<number> {
    // The engine reports a statement a moment after it has answered.
    const reported = () => new Promise((resolve) => setTimeout(resolve, 100));
    await reported();
    asked.length = 0;
    await run();
    await reported();
    return asked.length;
  }

  beforeEach(() => {
    // Only this file's people: others use the same database at the same time.
    vi.stubEnv("CHECKLIST_ENABLED", "cohort");
    push.mockClear();
    push.mockResolvedValue({ status: "sent", reason: "" });
    resetMorningMemoryForTests();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("one query for a pass with nothing due, whoever is on the list", async () => {
    const people = await Promise.all(Array.from({ length: 12 }, () => user()));
    for (const { userId } of people) await today(userId, "15:00");
    const early = after(DUE, -120);
    expect(await count(() => ringDueItems(early, after(early, 30)))).toBe(1);
    // The next one is known from the same query.
    const near = after(DUE, -20);
    let next: Date | null = null;
    expect(
      await count(async () => {
        ({ next } = await ringDueItems(near, after(near, 30)));
      }),
    ).toBe(1);
    expect(next).toEqual(DUE);
    expect(push).not.toHaveBeenCalled();
    await ringDueItems(DUE);
    expect(push).toHaveBeenCalledTimes(12);
    expect(await count(() => ringDueItems(after(DUE, 30)))).toBe(1);
    vi.stubEnv("CHECKLIST_ENABLED", "off");
    expect(await count(() => ringDueItems(DUE))).toBe(0);
  });

  it("one query while quiet hours or the rate limit hold somebody", async () => {
    const quiet = await user({ quietHoursStart: "14:00", quietHoursEnd: "16:00" });
    await today(quiet.userId, "15:00");
    expect(await count(() => ringDueItems(DUE))).toBe(1);
    expect((await ringDueItems(after(DUE, 3600))).rang).toBe(1);

    const limited = await user();
    await today(limited.userId, "15:00");
    push.mockResolvedValueOnce({ status: "skipped", reason: "rate_limited" });
    expect((await ringDueItems(DUE)).rang).toBe(0);
    expect(await count(() => ringDueItems(after(DUE, 30)))).toBe(1);
    expect((await ringDueItems(after(DUE, 301))).rang).toBe(1);
  });

  it("one query for a morning with nothing today, then none for the rest of the day", async () => {
    const people = await Promise.all(Array.from({ length: 12 }, () => user()));
    const configs = people.map((p) => ({ ...p, briefingOnPlan: true }));
    expect(await count(() => sendChecklistMornings(configs, after(MORNING, -3600)))).toBe(0);
    expect(await count(() => sendChecklistMornings(configs, MORNING))).toBe(1);
    expect(await count(() => sendChecklistMornings(configs, after(MORNING, 60)))).toBe(0);
    // A day later it is asked again, and only the one with something is read.
    await addItem(
      people[0].userId,
      { title: "Call the bank", due: { date: "2027-01-06", time: null } },
      MORNING,
    );
    const sent = await sendChecklistMornings(configs, after(MORNING, 86_400));
    expect([...sent.values()].filter((outcome) => outcome === "sent")).toHaveLength(1);
    expect(await count(() => sendChecklistMornings(configs, after(MORNING, 86_460)))).toBe(0);
  });

  it("moves the times when the zone is saved, without looking for it by the clock", async () => {
    const { userId } = await user();
    const item = await today(userId, "15:00");
    await prisma.automationConfig.update({
      where: { userId },
      data: { timezone: "Europe/Berlin" },
    });
    await zoneChanged(userId);
    const row = await prisma.task.findUniqueOrThrow({ where: { id: item?.id ?? "" } });
    expect(row.remindAt?.toISOString()).toBe("2027-01-05T14:00:00.000Z");
  });

  it("only reads when a list is opened again without a change", async () => {
    const { userId } = await user();
    await today(userId, "15:00");
    await listChecklist(userId, MORNING);
    const asks = await count(() => listChecklist(userId, MORNING));
    expect(asked.filter((sql) => /^\s*(INSERT|UPDATE|DELETE|BEGIN)/i.test(sql))).toEqual([]);
    expect(asks).toBeLessThanOrEqual(12);
  });
});
