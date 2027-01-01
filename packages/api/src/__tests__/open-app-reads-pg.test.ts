/**
 * What an open app asks for every minute (kept-answers.ts), on a real Postgres:
 * an unchanged answer reads no row, every change shows at once, and a server that
 * did not see the change, because another one made it, shows it as well. Every
 * mail here is made up.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.JUDGE_V3_POLICY = "true";
  process.env.JUDGE_V3_SHADOW = "true";
  return value;
});
const asked = vi.hoisted(() => [] as string[]);
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", async () => {
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", ({ query }) => asked.push(query));
  return { prisma: client, db: client };
});

import { Prisma } from "@prisma/client";
import type { NotificationDTO } from "../background.js";
import { prisma } from "../db.js";
import { dueInputsFor } from "../judge/v3/due-source.js";
import { rowsVersion } from "../kept-answers.js";
import { clearKeptRows } from "../kept-rows-memory.js";
import { keptMailRefs } from "../mail/mail-page-refs.js";
import { waitingOnThreads } from "../mail/sent-messages.js";
import { enrichNotifications } from "../notify/notification-center.js";

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

describe.skipIf(!url)("what an open app asks every minute (Postgres)", () => {
  const users: string[] = [];
  let userId = "";
  let other = "";

  const person = async () => {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    return id;
  };
  const mail = (over: object = {}, owner = userId) =>
    prisma.emailMessage.create({
      data: {
        userId: owner,
        gmailId: randomUUID(),
        threadId: randomUUID(),
        from: "Ann <ann@northwind.example>",
        to: "me@example.test",
        subject: "Contract",
        body: "Hello. Please sign the contract by 5pm today. Thanks",
        labels: ["INBOX"],
        receivedAt: new Date(),
        ...over,
      },
    });
  const sent = (threadId: string, over: object = {}, owner = userId) =>
    prisma.sentMessage.create({
      data: {
        userId: owner,
        gmailId: randomUUID(),
        threadId,
        to: "ann@northwind.example",
        subject: `About ${threadId}`,
        sentAt: daysAgo(5),
        inbox: "primary",
        ...over,
      },
    });
  /** Rows read, without the version texts. */
  const rowReads = () => asked.filter((sql) => /^SELECT/.test(sql) && !/md5\(/.test(sql));

  /** From here on: the client reports its queries a moment after they ran. */
  const startCounting = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    asked.length = 0;
  };
  const counted = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return rowReads();
  };

  beforeEach(async () => {
    if (!url) return;
    clearKeptRows();
    userId = await person();
    other = await person();
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("the version differs when one row goes and another comes with the same time", async () => {
    const at = new Date("2027-01-01T00:00:00Z");
    const label = (value: string) =>
      prisma.senderLabel.create({
        data: { userId, scope: "domain", value, category: "customer", updatedAt: at },
      });
    const version = async () => {
      const [row] = await prisma.$queryRaw<{ v: string }[]>(
        Prisma.sql`SELECT (${rowsVersion(Prisma.sql`"SenderLabel" t WHERE t."userId" = ${userId}`, [
          Prisma.sql`t."id"`,
          Prisma.sql`t."updatedAt"`,
        ])}) AS v`,
      );
      return row?.v;
    };
    await label("one.test");
    const before = await version();
    expect(await version()).toBe(before);
    // As many rows, and the stamps add up to the same.
    await prisma.senderLabel.deleteMany({ where: { userId } });
    await label("two.test");
    expect(await version()).not.toBe(before);
  });

  it("who I wait for: no row while nothing changed, every change at once", async () => {
    const waiting = async (owner = userId) =>
      (await waitingOnThreads(owner)).map(({ threadId, subject, to }) => [threadId, subject, to]);
    await sent("one");
    const second = await sent("two");
    await sent("theirs", {}, other);
    await mail({ threadId: "one", receivedAt: daysAgo(9) });
    const first = await waiting();
    expect(first.map(([thread]) => thread).sort()).toEqual(["one", "two"]);
    await startCounting();
    expect(await waiting()).toEqual(first);
    expect(await counted()).toEqual([]);
    expect((await waiting(other)).map(([thread]) => thread)).toEqual(["theirs"]);

    let answer = "";
    const changes: [string, () => Promise<unknown>][] = [
      ["an answer", async () => (answer = (await mail({ threadId: "one" })).id)],
      ["the answer gone", () => prisma.emailMessage.delete({ where: { id: answer } })],
      [
        "another recipient",
        () => prisma.sentMessage.update({ where: { id: second.id }, data: { to: "bo@x.example" } }),
      ],
      [
        "known as an unsubscribe",
        () =>
          prisma.sentMessage.update({ where: { id: second.id }, data: { origin: "unsubscribe" } }),
      ],
      ["another mail sent", () => sent("three")],
      [
        "my address",
        () =>
          prisma.user.update({ where: { id: userId }, data: { email: "ann@northwind.example" } }),
      ],
    ];
    for (const [what, change] of changes) {
      const before = await waiting();
      await change();
      const kept = await waiting();
      expect(kept, what).not.toEqual(before);
      clearKeptRows();
      expect(kept, what).toEqual(await waiting());
    }
    // The address is taken by a unique key: free it for the next run.
    await prisma.user.update({ where: { id: userId }, data: { email: `${userId}@example.test` } });
  });

  const bell = (sourceEmailId: string): NotificationDTO => ({
    id: `n-${sourceEmailId}`,
    type: "email",
    title: "Urgent email",
    message: "Ann: Contract",
    isRead: false,
    link: null,
    conversationId: null,
    sourceEmailId,
    pendingActionId: null,
    pendingActionStatus: null,
    createdAt: new Date().toISOString(),
  });
  const item = (sourceId: string, evidence: string) =>
    prisma.attentionItem.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId,
        type: "REPLY_NEEDED",
        title: "Contract",
        tier: "PUSH",
        tierReason: "Signature needed today",
        v3PolicyVersion: "v3.1",
        v3Decision: {
          basis: "llm",
          reasons: [{ code: "ask_due_soon", fact: "asks[0]", evidence, params: {} }],
          threadTurn: null,
        },
      },
    });
  const reasons = async (ids: string[], owner = userId) =>
    (await enrichNotifications(owner, ids.map(bell), { language: async () => "en" })).map(
      ({ reason, lane }) => ({ reason, lane }),
    );

  it("the bell: no row and no body again for a reason it gave, every change at once", async () => {
    const quoted = await mail();
    const row = await item(quoted.id, "Please sign the contract by 5pm today");
    const ids = [quoted.id];
    const first = await reasons(ids);
    expect(first[0]?.reason).toMatchObject({ verified: true, quoteIn: "body" });
    await startCounting();
    expect(await reasons(ids)).toEqual(first);
    expect((await counted()).filter((sql) => /"(AttentionItem|EmailMessage)"/.test(sql))).toEqual(
      [],
    );
    expect((await reasons(ids, other))[0]?.reason).toBeUndefined();

    // Another lane: the rows are read, the body is not.
    await prisma.attentionItem.update({ where: { id: row.id }, data: { tier: "QUEUE" } });
    await startCounting();
    expect(await reasons(ids)).toEqual([{ ...first[0], lane: "QUEUE" }]);
    expect((await counted()).filter((sql) => /"body"/.test(sql))).toEqual([]);

    // The sentence is no longer in the mail: no longer shown as its words.
    await prisma.emailMessage.update({ where: { id: quoted.id }, data: { body: "Never mind." } });
    expect((await reasons(ids))[0]?.reason).toMatchObject({ verified: false });
    await prisma.attentionItem.delete({ where: { id: row.id } });
    expect((await reasons(ids))[0]).toEqual({ reason: undefined, lane: undefined });
  });

  it("the plain mail list: the ids only when the page is another", async () => {
    const linked = await prisma.linkedInboxAccount.create({
      data: { userId, email: "second@example.test", provider: "GOOGLE", accessToken: "x" },
    });
    const first = await mail({ receivedAt: daysAgo(1) });
    const second = await mail({ receivedAt: daysAgo(2), linkedInboxAccountId: linked.id });
    await mail({}, other);
    const view = { unread: false, inbox: undefined, byId: true, skip: 0, take: 2 };
    /** The page, and whether its ids were read. */
    const page = async (over: Partial<typeof view> | { inbox: string } = {}) => {
      const asks = { ...view, ...over };
      let read = false;
      const refs = await keptMailRefs(userId, asks, () => {
        read = true;
        return prisma.emailMessage.findMany({
          where: {
            userId,
            ...(asks.unread ? { isRead: false } : {}),
            ...(asks.inbox
              ? { linkedInboxAccountId: asks.inbox === "primary" ? null : asks.inbox }
              : {}),
          },
          select: { id: true, updatedAt: true },
          orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
          skip: asks.skip,
          take: asks.take,
        });
      });
      return { ids: refs.map(({ id }) => id), read };
    };
    const both = [first.id, second.id];
    expect(await page()).toEqual({ ids: both, read: true });
    expect(await page()).toEqual({ ids: both, read: false });
    expect(await page({ inbox: "primary" })).toEqual({ ids: [first.id], read: true });
    expect(await page({ inbox: linked.id })).toEqual({ ids: [second.id], read: true });
    expect(await page({ skip: 1 })).toEqual({ ids: [second.id], read: true });
    expect(await page({ unread: true })).toEqual({ ids: both, read: true });

    await prisma.emailMessage.update({ where: { id: first.id }, data: { isRead: true } });
    expect(await page({ unread: true })).toEqual({ ids: [second.id], read: true });
    expect(await page()).toEqual({ ids: both, read: true });
    const third = await mail({ receivedAt: new Date() });
    expect(await page()).toEqual({ ids: [third.id, first.id], read: true });
    await prisma.emailMessage.delete({ where: { id: third.id } });
    expect(await page()).toEqual({ ids: both, read: true });
    expect(await page({ inbox: linked.id })).toEqual({ ids: [second.id], read: false });
  });

  it("the deadlines of listed mail: no row while nothing changed, every change at once", async () => {
    const listed = await mail();
    const source = await mail({ threadId: listed.threadId });
    const due = async () => {
      const { byEmail, timeZone } = await dueInputsFor(userId, [listed.id]);
      return { ...byEmail.get(listed.id), timeZone };
    };
    const promise = { userId, sourceId: source.id };
    const tomorrow = new Date(Date.now() + DAY_MS);
    const changes: [string, () => Promise<unknown>][] = [
      [
        "an ask read from the mail",
        () =>
          prisma.attentionFacts.create({
            data: {
              userId,
              source: "EMAIL",
              sourceId: listed.id,
              factsVersion: 1,
              factsSource: "llm",
              extractedAt: new Date(),
              facts: {
                asks: [{ kind: "provide", due: tomorrow.toISOString(), evidence: "by 5pm today" }],
              },
              evidenceCheck: {},
            },
          }),
      ],
      [
        "a promise in the thread",
        () =>
          prisma.commitment.create({
            data: {
              ...promise,
              title: "Send it",
              owner: "USER",
              status: "OPEN",
              sourceType: "EMAIL",
              threadId: listed.threadId,
              dueAt: tomorrow,
              dedupKey: randomUUID(),
            },
          }),
      ],
      [
        "the promise later",
        () => prisma.commitment.updateMany({ where: promise, data: { dueAt: daysAgo(-3) } }),
      ],
      [
        "the promise kept",
        () => prisma.commitment.updateMany({ where: promise, data: { status: "DONE" } }),
      ],
      [
        "another time zone",
        () => prisma.automationConfig.create({ data: { userId, timezone: "America/New_York" } }),
      ],
    ];
    for (const [what, change] of changes) {
      const before = await due();
      await startCounting();
      expect(await due(), what).toEqual(before);
      expect(await counted(), what).toEqual([]);
      await change();
      const kept = await due();
      expect(kept, what).not.toEqual(before);
      clearKeptRows();
      expect(kept, what).toEqual(await due());
    }
    expect((await dueInputsFor(other, [listed.id])).byEmail.size).toBe(0);
  });

  it("two servers: neither shows an older answer than the other gave", async () => {
    const server = async () => {
      vi.resetModules();
      return {
        sent: await import("../mail/sent-messages.js"),
        bell: await import("../notify/notification-center.js"),
      };
    };
    const a = await server();
    const b = await server();
    const threads = async ({ sent: { waitingOnThreads: read } }: typeof a) =>
      (await read(userId)).map(({ threadId }) => threadId).sort();
    const { id } = await mail();
    const row = await item(id, "Please sign the contract by 5pm today");
    const lane = async ({ bell: { enrichNotifications: read } }: typeof a) =>
      (await read(userId, [bell(id)], { language: async () => "en" }))[0]?.lane;
    await sent("first");
    // Both hold an answer; one serves for a while, then the other again.
    for (const one of [a, b]) {
      expect(await threads(one)).toEqual(["first"]);
      expect(await lane(one)).toBe("PUSH");
    }
    await sent("second");
    await prisma.attentionItem.update({ where: { id: row.id }, data: { tier: "INFO" } });
    for (const one of [b, a]) {
      expect(await threads(one)).toEqual(["first", "second"]);
      expect(await lane(one)).toBe("INFO");
    }
    await prisma.sentMessage.deleteMany({ where: { userId, threadId: "first" } });
    for (const one of [a, b, a]) expect(await threads(one)).toEqual(["second"]);
  });
});
