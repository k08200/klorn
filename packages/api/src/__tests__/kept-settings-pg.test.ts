/**
 * kept-settings.ts on a real Postgres: the schedulers read every account's
 * settings again only when one was written, or an account came or went.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { keptSettings } from "../kept-settings.js";

describe.skipIf(!url)("the settings the schedulers ask for (Postgres)", () => {
  const ids = [randomUUID(), randomUUID()] as const;
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [...ids] } } });
    await prisma.$disconnect();
  });

  it("are read again after every change, and only then", async () => {
    for (const id of ids) await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    await prisma.automationConfig.create({ data: { userId: ids[0], briefingTime: "06:00" } });
    const read = vi.fn(() =>
      prisma.automationConfig.findMany({
        where: { userId: { in: [...ids] } },
        orderBy: { createdAt: "asc" },
      }),
    );
    const times = async () => (await keptSettings("test", read)).map((row) => row.briefingTime);
    /** Other tests may write settings of their own at the same time: then it reads once more. */
    const reads = async (expected: string[]) => {
      expect(await times()).toEqual(expected);
      return read.mock.calls.length;
    };
    expect(await reads(["06:00"])).toBe(1);
    await vi.waitFor(async () => {
      const before = read.mock.calls.length;
      expect(await reads(["06:00"])).toBe(before);
    });
    await prisma.automationConfig.update({
      where: { userId: ids[0] },
      data: { briefingTime: "07:00" },
    });
    await reads(["07:00"]);
    await prisma.automationConfig.create({ data: { userId: ids[1], briefingTime: "08:00" } });
    await reads(["07:00", "08:00"]);
    await prisma.user.delete({ where: { id: ids[0] } });
    await reads(["08:00"]);
  });
});
