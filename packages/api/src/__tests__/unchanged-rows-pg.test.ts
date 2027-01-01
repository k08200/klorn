/**
 * Real-Postgres proof of kept-rows.ts: unchanged rows are not sent again, and a
 * change made by anyone (another process, raw SQL, a delete, a new row) is seen
 * by the very next read. Every mail here is made up.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient();
  return { prisma: client, db: client };
});

import { prisma } from "../db.js";
import { listLaneInfoByEmail, listV3RowsByEmail } from "../judge/email-lanes.js";
import { dueInputsFor } from "../judge/v3/due-source.js";
import { CheckedRows, updatedAtVersion } from "../kept-rows.js";
import { clearKeptRows } from "../kept-rows-memory.js";
import { googleTokenRow } from "../mail/google-token-row.js";
import { relabelRows } from "../mail/mail-action-apply.js";
import { storedMails } from "../mail/stored-mails.js";

const describePg = url ? describe : describe.skip;
const users = [randomUUID(), randomUUID()];
const load = vi.fn((userId: string, ids: string[]) =>
  prisma.emailMessage.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, subject: true, labels: true, updatedAt: true },
  }),
);
const mails = new CheckedRows({
  name: "kept-rows-pg",
  table: Prisma.sql`"EmailMessage"`,
  match: Prisma.sql`t."id" = k."key"`,
  load,
  keyOf: ({ id }) => id,
  versionOf: updatedAtVersion,
});

async function mail(userId = users[0], id = randomUUID()) {
  await prisma.emailMessage.create({
    data: {
      id,
      userId,
      gmailId: randomUUID(),
      from: "Someone <someone@example.com>",
      to: "me@example.com",
      subject: "Hello",
      labels: ["INBOX"],
      receivedAt: new Date(),
    },
  });
  return id;
}

describePg("rows kept in memory (Postgres)", () => {
  beforeAll(async () => {
    for (const id of users) await prisma.user.create({ data: { id, email: `${id}@example.com` } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });
  beforeEach(() => {
    clearKeptRows();
    load.mockClear();
  });

  it("reads rows once while nothing changed, one without a row included", async () => {
    const ids = [await mail(), await mail(), randomUUID()];
    const first = await mails.read(users[0], ids);
    expect([...first.keys()].sort()).toEqual(ids.slice(0, 2).sort());
    expect(await mails.read(users[0], ids)).toEqual(first);
    expect(await mails.read(users[0], ids.slice(1))).toEqual(
      new Map([[ids[1], first.get(ids[1])]]),
    );
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("sees at once what changed elsewhere, and reads only that", async () => {
    const ids = [await mail(), await mail(), await mail(), randomUUID()];
    await mails.read(users[0], ids);
    await prisma.emailMessage.update({ where: { id: ids[0] }, data: { subject: "Changed" } });
    await relabelRows(users[0], [ids[1]], { add: "SPAM", remove: "INBOX" });
    await prisma.emailMessage.delete({ where: { id: ids[2] } });
    await mail(users[0], ids[3]);
    const now = await mails.read(users[0], ids);
    expect(now.get(ids[0])?.subject).toBe("Changed");
    expect(now.get(ids[1])?.labels).toEqual(["SPAM"]);
    expect(now.has(ids[2])).toBe(false);
    expect(now.has(ids[3])).toBe(true);
    await mails.read(users[0], ids);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("never serves another user's row", async () => {
    const id = await mail();
    await mails.read(users[0], [id]);
    expect((await mails.read(users[1], [id])).size).toBe(0);
    await prisma.emailMessage.update({ where: { id }, data: { userId: users[1] } });
    expect((await mails.read(users[0], [id])).size).toBe(0);
  });

  it("keeps the lanes of a mail list current", async () => {
    const id = await mail();
    expect((await listLaneInfoByEmail(users[0], [id])).size).toBe(0);
    const item = await prisma.attentionItem.create({
      data: {
        userId: users[0],
        source: "EMAIL",
        sourceId: id,
        type: "REPLY_NEEDED",
        title: "Hello",
        tier: "QUEUE",
        tierReason: "waiting",
        v3Decision: { basis: "llm" },
      },
    });
    const findMany = vi.spyOn(prisma.attentionItem, "findMany");
    for (let i = 0; i < 2; i += 1) {
      const lanes = await listLaneInfoByEmail(users[0], [id]);
      expect(lanes.get(id)).toEqual({ tier: "QUEUE", reason: "waiting" });
      const v3 = await listV3RowsByEmail(users[0], [id]);
      expect(v3.get(id)).toMatchObject({ status: "OPEN", v3Decision: { basis: "llm" } });
    }
    expect(findMany).toHaveBeenCalledTimes(1);
    await prisma.attentionItem.update({ where: { id: item.id }, data: { tier: "PUSH" } });
    expect((await listLaneInfoByEmail(users[0], [id])).get(id)?.tier).toBe("PUSH");
    expect((await listV3RowsByEmail(users[0], [id])).get(id)?.tier).toBe("PUSH");
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it("reads the facts of listed mail once, and again when the mail was read anew", async () => {
    const id = await mail();
    const where = {
      userId_source_sourceId: { userId: users[0], source: "EMAIL" as const, sourceId: id },
    };
    const due = async () => (await dueInputsFor(users[0], [id])).byEmail.get(id)?.ask?.at;
    expect(await due()).toBeUndefined();
    const facts = (day: string) => ({ asks: [{ due: `${day}T09:00:00Z`, evidence: "by then" }] });
    await prisma.attentionFacts.create({
      data: {
        userId: users[0],
        source: "EMAIL",
        sourceId: id,
        factsVersion: 1,
        factsSource: "llm",
        extractedAt: new Date(),
        facts: facts("2026-12-17"),
        evidenceCheck: {},
      },
    });
    const findMany = vi.spyOn(prisma.attentionFacts, "findMany");
    for (let i = 0; i < 3; i += 1) expect(await due()).toEqual(new Date("2026-12-17T09:00:00Z"));
    expect(findMany).toHaveBeenCalledTimes(1);
    await prisma.attentionFacts.update({ where, data: { facts: facts("2026-12-18") } });
    expect(await due()).toEqual(new Date("2026-12-18T09:00:00Z"));
    await prisma.attentionFacts.delete({ where });
    expect(await due()).toBeUndefined();
  });

  it("keeps a grant through the marks of a sync, and sees a new token or none at once", async () => {
    const where = { userId_provider: { userId: users[0], provider: "google" } };
    expect(await googleTokenRow(users[0])).toBeNull();
    const expiresAt = new Date("2026-12-31T10:00:00.123Z");
    const grant = { accessToken: "sealed-a", refreshToken: "sealed-r", expiresAt };
    await prisma.userToken.create({ data: { userId: users[0], provider: "google", ...grant } });
    const findFirst = vi.spyOn(prisma.userToken, "findFirst");
    for (const historyId of ["1", "2", "3"]) {
      expect(await googleTokenRow(users[0])).toMatchObject(grant);
      await prisma.userToken.update({ where, data: { historyId, lastSyncedAt: new Date() } });
    }
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(await googleTokenRow(users[1])).toBeNull();

    for (const data of [
      { accessToken: "sealed-b" },
      { refreshToken: null },
      { expiresAt: null },
      { gmailWatchExpiresAt: expiresAt },
    ]) {
      await prisma.userToken.update({ where, data });
      expect(await googleTokenRow(users[0])).toMatchObject(data);
    }
    findFirst.mockClear();
    await googleTokenRow(users[0]);
    expect(findFirst).not.toHaveBeenCalled();
    await prisma.userToken.delete({ where });
    expect(await googleTokenRow(users[0])).toBeNull();
  });

  it("looks up polled mail by its id at the provider, and sees a flag set elsewhere", async () => {
    const id = await mail();
    const { gmailId } = await prisma.emailMessage.findUniqueOrThrow({ where: { id } });
    const read = async (userId = users[0]) => (await storedMails(userId, [gmailId])).get(gmailId);
    const findMany = vi.spyOn(prisma.emailMessage, "findMany");
    for (let i = 0; i < 3; i += 1) expect(await read()).toMatchObject({ id, isRead: false });
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(await read(users[1])).toBeUndefined();
    await prisma.emailMessage.update({ where: { id }, data: { isRead: true } });
    expect(await read()).toMatchObject({ id, isRead: true });
    await prisma.emailMessage.delete({ where: { id } });
    expect(await read()).toBeUndefined();
  });
});
