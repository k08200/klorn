/**
 * A Gmail INBOX too large for a NOT IN list, compared by a real Postgres: only
 * the mail that left the INBOX goes, and only that mail is read.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const google = vi.hoisted(() => ({ inbox: [] as string[] }));

vi.mock("googleapis", () => ({
  google: {
    gmail: () => ({
      users: {
        messages: {
          list: async () => ({ data: { messages: google.inbox.map((id) => ({ id })) } }),
          get: async () => ({ data: { labelIds: ["INBOX"] } }),
        },
      },
    }),
  },
}));
vi.mock("../mail/gmail.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAuthedClient: async () => ({}),
}));
vi.mock("../mail/provider-archives.js", () => ({ noteProviderArchives: vi.fn() }));

import { prisma } from "../db.js";
import { reconcileEmails } from "../mail/email-sync.js";
import { noteProviderArchives } from "../mail/provider-archives.js";

describe.skipIf(!PG_URL)("a very large INBOX against real Postgres", () => {
  const users: string[] = [];
  const person = async () => {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    return id;
  };
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("removes what left the INBOX and nothing else", async () => {
    const userId = await person();
    const other = await person();
    const { id: linked } = await prisma.linkedInboxAccount.create({
      data: {
        userId,
        email: `second-${userId}@example.test`,
        provider: "GOOGLE",
        accessToken: "x",
        refreshToken: "x",
      },
    });
    const mail = (gmailId: string, over: object = {}) =>
      prisma.emailMessage.create({
        data: {
          userId,
          gmailId,
          from: "a@example.test",
          to: "me@example.test",
          subject: gmailId,
          labels: ["INBOX"],
          receivedAt: new Date(),
          syncedAt: new Date(Date.now() - 60_000),
          ...over,
        },
      });
    const listed = `in-${userId}`;
    await mail(listed);
    const gone = await mail(`gone-${userId}`);
    await mail(`spam-${userId}`, { labels: ["SPAM"] });
    await mail(`just-synced-${userId}`, { syncedAt: new Date(Date.now() + 60_000) });
    await mail(`linked-${userId}`, { linkedInboxAccountId: linked });
    await mail(`other-${userId}`, { userId: other });
    google.inbox = [listed, ...Array.from({ length: 70_000 }, (_, i) => `m${i}`)];

    expect((await reconcileEmails(userId)).removed).toBe(1);

    const left = await prisma.emailMessage.findMany({
      where: { userId: { in: [userId, other] } },
      select: { gmailId: true },
    });
    expect(left.map(({ gmailId }) => gmailId.replace(`-${userId}`, "")).sort()).toEqual([
      "in",
      "just-synced",
      "linked",
      "other",
      "spam",
    ]);
    expect(vi.mocked(noteProviderArchives).mock.calls[0]?.[2]).toEqual([
      { id: gone.id, gmailId: gone.gmailId, receivedAt: gone.receivedAt },
    ]);
  });
});
