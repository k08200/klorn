/**
 * Real-Postgres proof of the attachments kept in memory (mail/email-attachments.ts)
 * and of the candidate intake that reads them on every sync: their text is read
 * once, and a new, changed or removed attachment is seen at once.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
/** Every statement the code under test sends. */
const sent = vi.hoisted(() => [] as string[]);
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", ({ query }) => void sent.push(query));
  return { prisma: client, db: client };
});

import { prisma } from "../db.js";
import { listEmailAttachments } from "../mail/email-attachments.js";
import {
  listCandidateIntakes,
  syncCandidateIntakeForEmail,
  syncRecentCandidateIntakes,
} from "../mail/email-candidate-intake.js";
import { allReported, startCount } from "./helpers/sent-statements.js";

const describePg = url ? describe : describe.skip;
const users = [randomUUID(), randomUUID()];
const textReads = () => sent.filter((query) => query.includes('"contentText"')).length;

async function mail(userId = users[0]) {
  const { id } = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: randomUUID(),
      from: "Someone <someone@example.com>",
      to: "me@example.com",
      subject: "Hello",
      receivedAt: new Date(),
    },
  });
  return id;
}

const file = (emailId: string, filename: string, minute = 0) =>
  prisma.emailAttachment.create({
    data: {
      userId: users[0],
      emailId,
      gmailAttachmentId: randomUUID(),
      partKey: randomUUID(),
      filename,
      mimeType: "text/plain",
      contentText: `First line\n\n${"long text ".repeat(500)}`,
      analysisStatus: "DONE",
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    },
  });

describePg("attachments kept in memory (Postgres)", () => {
  beforeAll(async () => {
    for (const id of users) await prisma.user.create({ data: { id, email: `${id}@example.com` } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("reads their text once, and again when one comes, changes or goes", async () => {
    const [first, second, bare] = [await mail(), await mail(), await mail()];
    await file(second, "b.txt", 2);
    const a = await file(first, "a.txt", 1);
    const c = await file(first, "c.txt", 3);
    const list = async () =>
      (await listEmailAttachments([second, first, bare], users[0])).map((f) => f.filename);
    await startCount(prisma, sent);
    // Over all mails in the order they came, as before.
    for (let i = 0; i < 3; i += 1) expect(await list()).toEqual(["a.txt", "b.txt", "c.txt"]);
    await allReported(prisma, sent);
    expect(textReads()).toBe(1);
    const [shown] = await listEmailAttachments([first], users[0]);
    expect(shown.textPreview).toMatch(/^First line\nlong text/);
    expect(await listEmailAttachments([first], users[1])).toEqual([]);

    await prisma.$executeRaw`
      UPDATE "EmailAttachment" SET "filename" = 'renamed.txt', "updatedAt" = NOW() WHERE "id" = ${a.id}`;
    expect(await list()).toEqual(["renamed.txt", "b.txt", "c.txt"]);
    await prisma.emailAttachment.delete({ where: { id: c.id } });
    await file(bare, "d.txt", 4);
    expect(await list()).toEqual(["renamed.txt", "b.txt", "d.txt"]);
  });

  it("keeps the candidate intake as current as before without reading the text again", async () => {
    const id = await mail();
    const { id: fileId } = await file(id, "resume.txt");
    await syncRecentCandidateIntakes(users[0]);
    const [before] = await listCandidateIntakes({ userId: users[0] });
    expect(before).toMatchObject({ emailId: id, status: "NEEDS_INFO" });
    await startCount(prisma, sent);
    await syncRecentCandidateIntakes(users[0]);
    await allReported(prisma, sent);
    expect(textReads()).toBe(0);
    const [after] = await listCandidateIntakes({ userId: users[0] });
    expect(after.id).toBe(before.id);
    expect(Date.parse(after.lastDetectedAt)).toBeGreaterThan(Date.parse(before.lastDetectedAt));

    await prisma.emailAttachment.update({ where: { id: fileId }, data: { summary: "Read" } });
    await syncRecentCandidateIntakes(users[0]);
    const [changed] = await listCandidateIntakes({ userId: users[0] });
    expect(changed.evidenceFiles[0].summary).toBe("Read");
    expect(await syncCandidateIntakeForEmail({ userId: users[0], emailId: id })).toMatchObject({
      id: before.id,
      emailId: id,
    });
  });
});
