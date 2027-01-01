/**
 * The acted-elsewhere page of the aging sweep on a real Postgres: which open
 * items it closes, and that it walks on from page to page. Every mail is made up.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.ATTENTION_AGING_ENABLED = "true";
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { ACTED_SCAN_PAGE, sweepAttentionAging } from "../judge/attention-aging.js";

describe.skipIf(!url)("the acted-elsewhere sweep (Postgres)", () => {
  const users = [randomUUID(), randomUUID()] as const;
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [...users] } } });
    await prisma.$disconnect();
  });

  it("closes items whose mail is gone or left the folders Klorn reads, past the first page too", async () => {
    for (const id of users) await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    const mail = (id: string, labels: string[], userId: string = users[0]) => ({
      id,
      userId,
      gmailId: id,
      from: "a@example.test",
      to: "me@example.test",
      subject: id,
      labels,
      receivedAt: new Date(),
    });
    const ids = (tag: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${tag}-${i}-${users[0]}`);
    const open = ids("inbox", ACTED_SCAN_PAGE + 20);
    const spam = ids("spam", 1);
    const gone = ids("gone", 2);
    const archived = ids("archived", 2);
    const foreign = ids("foreign", 1);
    await prisma.emailMessage.createMany({
      data: [
        ...open.map((id) => mail(id, ["INBOX", "UNREAD"])),
        ...spam.map((id) => mail(id, ["SPAM"])),
        ...archived.map((id, i) => mail(id, i ? ["ARCHIVE"] : [])),
        ...foreign.map((id) => mail(id, ["INBOX"], users[1])),
      ],
    });
    await prisma.attentionItem.createMany({
      data: [...open, ...spam, ...gone, ...archived, ...foreign].map((sourceId) => ({
        userId: users[0],
        source: "EMAIL" as const,
        sourceId,
        type: "REPLY_NEEDED" as const,
        title: "x",
        tier: "PUSH",
      })),
    });

    await sweepAttentionAging();

    const closed = await prisma.attentionItem.findMany({
      where: { userId: users[0], status: "RESOLVED" },
      select: { sourceId: true, resolvedReason: true },
    });
    expect(closed.map(({ sourceId }) => sourceId).sort()).toEqual(
      [...gone, ...archived, ...foreign].sort(),
    );
    expect(new Set(closed.map(({ resolvedReason }) => resolvedReason))).toEqual(
      new Set(["aging:acted"]),
    );
  });
});
