import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres check of the chat-card key (migration
// 20261218120000_calendar_event_chat_draft_id): one CalendarEvent per
// (userId, chatDraftId), any number of rows without a card, and Prisma
// reporting the refusal as P2002 — what routes/calendar.ts saveDraftOnce
// catches when two instances save the same card. Mocked SQL cannot prove a
// partial unique index. Skipped unless KLORN_TEST_PG_URL points at a database
// with every migration applied.
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const url = process.env.KLORN_TEST_PG_URL;
  return { prisma: url ? new PrismaClient({ datasources: { db: { url } } }) : {} };
});

import { prisma } from "../db.js";

const describePg = process.env.KLORN_TEST_PG_URL ? describe : describe.skip;

const userA = `u-${randomUUID()}`;
const userB = `u-${randomUUID()}`;

function row(userId: string, chatDraftId?: string) {
  return prisma.calendarEvent.create({
    data: {
      userId,
      provider: "LOCAL",
      title: "Team sync",
      startTime: new Date("2027-03-01T17:00:00Z"),
      endTime: new Date("2027-03-01T17:30:00Z"),
      ...(chatDraftId ? { chatDraftId } : {}),
    },
  });
}

describePg("CalendarEvent chatDraftId key (real Postgres)", () => {
  beforeAll(async () => {
    for (const id of [userA, userB]) {
      await prisma.$executeRaw`
        INSERT INTO "User" ("id", "email", "updatedAt") VALUES (${id}, ${`${id}@test.local`}, NOW())`;
    }
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "CalendarEvent" WHERE "userId" IN (${userA}, ${userB})`;
    await prisma.$executeRaw`DELETE FROM "User" WHERE "id" IN (${userA}, ${userB})`;
    await prisma.$disconnect();
  });

  it("refuses a second row for the same card with P2002", async () => {
    const draftId = randomUUID();
    await row(userA, draftId);
    await expect(row(userA, draftId)).rejects.toMatchObject({ code: "P2002" });
  });

  it("keys the card per user", async () => {
    const draftId = randomUUID();
    await row(userA, draftId);
    await expect(row(userB, draftId)).resolves.toMatchObject({ chatDraftId: draftId });
  });

  it("allows any number of rows that came from no card", async () => {
    await row(userA);
    await row(userA);
    const count = await prisma.calendarEvent.count({
      where: { userId: userA, chatDraftId: null },
    });
    expect(count).toBeGreaterThanOrEqual(2);
  });

  it("frees the card once its row is deleted", async () => {
    const draftId = randomUUID();
    const first = await row(userA, draftId);
    await prisma.calendarEvent.delete({ where: { id: first.id } });
    await expect(row(userA, draftId)).resolves.toMatchObject({ chatDraftId: draftId });
  });
});
