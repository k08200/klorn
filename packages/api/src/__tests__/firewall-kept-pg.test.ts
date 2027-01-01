/**
 * GET /api/inbox/firewall on a real Postgres, asked again and again: while
 * nothing changed no row is read, and after every kind of change the next answer
 * is the one a process that had kept nothing gives. Every mail here is made up.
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
  process.env.DUE_HORIZON = "true";
  process.env.TODAY_ENDED_MAIL_ENABLED = "true";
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

import { TRUST_HALF_LIFE_DAYS } from "../config.js";
import { prisma } from "../db.js";
import { clearKeptRows } from "../kept-rows-memory.js";
import { firewallList } from "../routes/firewall.js";

const DAY_MS = 86_400_000;

describe.skipIf(!url)("the firewall list kept in memory (Postgres)", () => {
  const users: string[] = [];
  let userId = "";
  let other = "";
  let linked = "";

  const person = async () => {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    await prisma.automationConfig.create({ data: { userId: id, timezone: "Asia/Seoul" } });
    return id;
  };
  const mail = async (subject: string, over: object = {}, owner = userId) => {
    const row = await prisma.emailMessage.create({
      data: {
        userId: owner,
        gmailId: randomUUID(),
        threadId: randomUUID(),
        from: "Ann <ann@northwind.example>",
        to: "me@example.test",
        subject,
        snippet: "hello",
        labels: ["INBOX"],
        receivedAt: new Date(Date.now() - 60_000),
        ...over,
      },
    });
    await prisma.attentionItem.create({
      data: {
        userId: owner,
        source: "EMAIL",
        sourceId: row.id,
        type: "REPLY_NEEDED",
        title: subject,
        tier: "PUSH",
      },
    });
    return row;
  };
  const facts = (sourceId: string, value: object) =>
    prisma.attentionFacts.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId,
        factsVersion: 1,
        factsSource: "llm",
        extractedAt: new Date(),
        facts: value,
        evidenceCheck: {},
      },
    });
  const list = async (inbox?: string, owner = userId) => {
    const answer = await firewallList(owner, { inbox, reasonLanguage: "en", readOnly: true });
    // Worked out from the clock on every request.
    return {
      ...answer,
      rankedAt: undefined,
      todayPush: answer.todayPush && { ...answer.todayPush, since: undefined },
    };
  };
  const rowReads = () =>
    asked.filter((sql) => /^SELECT/.test(sql) && !/md5\(|count\(|COUNT\(/.test(sql));

  /** The client reports its queries a moment after they ran. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

  beforeEach(async () => {
    if (!url) return;
    clearKeptRows();
    userId = await person();
    other = await person();
    ({ id: linked } = await prisma.linkedInboxAccount.create({
      data: { userId, email: "second@example.test", provider: "GOOGLE", accessToken: "x" },
    }));
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("reads no row of the list while nothing changed", async () => {
    const { id } = await mail("Offer");
    await facts(id, { kind: "person", asks: [] });
    const first = await list();
    await settled();
    asked.length = 0;
    expect(await list()).toEqual(first);
    await settled();
    expect(
      rowReads().filter((sql) => /"(AttentionItem|EmailMessage|AttentionFacts)"/.test(sql)),
    ).toEqual([]);
  });

  it("after one mail changed reads that mail only", async () => {
    const changed = await mail("One");
    await mail("Two");
    await list();
    await prisma.emailMessage.update({ where: { id: changed.id }, data: { isRead: true } });
    await settled();
    asked.length = 0;
    await list();
    await settled();
    const snippets = asked.filter((sql) => /"snippet"/.test(sql));
    expect(snippets).toHaveLength(1);
    expect(snippets[0]).toMatch(/"id" = \$|"id" IN \(\$\d+\)/);
  });

  it("sees every kind of change at once", async () => {
    const first = await mail("First");
    const second = await mail("Second", { linkedInboxAccountId: linked });
    const contact = { userId, contactEmail: "ann@northwind.example" };
    const firstItem = { userId, source: "EMAIL" as const, sourceId: first.id };
    const changes: [string, () => Promise<unknown>][] = [
      ["a new mail", () => mail("Third")],
      [
        "a mail read",
        () => prisma.emailMessage.update({ where: { id: first.id }, data: { isRead: true } }),
      ],
      [
        "another lane",
        () => prisma.attentionItem.updateMany({ where: firstItem, data: { tier: "QUEUE" } }),
      ],
      [
        "facts with a deadline",
        () =>
          facts(first.id, {
            kind: "person",
            asks: [
              {
                kind: "provide",
                object: "the plan",
                due: new Date(Date.now() + DAY_MS).toISOString(),
                evidence: "by tomorrow",
              },
            ],
          }),
      ],
      [
        "an attachment",
        () =>
          prisma.emailAttachment.create({
            data: {
              userId,
              emailId: first.id,
              gmailAttachmentId: randomUUID(),
              filename: "plan.pdf",
              mimeType: "application/pdf",
              size: 10,
            },
          }),
      ],
      [
        "the attachment gone",
        () => prisma.emailAttachment.deleteMany({ where: { emailId: first.id } }),
      ],
      [
        "a sent answer",
        () =>
          prisma.contactEngagementScore.create({
            data: { ...contact, outboundCount: 3, lastEngagedAt: new Date() },
          }),
      ],
      [
        "trust",
        () =>
          prisma.contactTrustScore.create({ data: { ...contact, onTimeCount: 5, totalCount: 5 } }),
      ],
      [
        "a label for the sender",
        () =>
          prisma.senderLabel.create({
            data: {
              userId,
              scope: "sender",
              value: "ann@northwind.example",
              category: "customer",
            },
          }),
      ],
      ["the label gone", () => prisma.senderLabel.deleteMany({ where: { userId } })],
      [
        "a company domain",
        () =>
          prisma.user.update({
            where: { id: userId },
            data: { companyDomains: ["northwind.example"] },
          }),
      ],
      [
        "another address of the linked account",
        () =>
          prisma.linkedInboxAccount.update({
            where: { id: linked },
            data: { email: "renamed@example.test" },
          }),
      ],
      [
        "another time zone",
        () =>
          prisma.automationConfig.update({
            where: { userId },
            data: { timezone: "America/New_York" },
          }),
      ],
      [
        "a promise in the thread",
        () =>
          prisma.commitment.create({
            data: {
              userId,
              title: "Send it",
              owner: "USER",
              status: "OPEN",
              sourceType: "EMAIL",
              sourceId: second.id,
              threadId: second.threadId,
              dueAt: new Date(Date.now() + DAY_MS),
              dedupKey: randomUUID(),
            },
          }),
      ],
      ["the promise gone", () => prisma.commitment.deleteMany({ where: { userId } })],
      [
        "an item closed",
        () =>
          prisma.attentionItem.updateMany({
            where: { userId, sourceId: second.id },
            data: { status: "RESOLVED" },
          }),
      ],
      ["a mail deleted", () => prisma.emailMessage.delete({ where: { id: first.id } })],
    ];
    await list();
    for (const [what, change] of changes) {
      await change();
      const kept = await list();
      clearKeptRows();
      expect(kept, what).toEqual(await list());
    }
  });

  it("lets a sender's badge lapse with time, though no row changed", async () => {
    await mail("Offer");
    const lapses = Math.max(30, TRUST_HALF_LIFE_DAYS * 2) * 86_400_000;
    await prisma.contactTrustScore.create({
      data: {
        userId,
        contactEmail: "ann@northwind.example",
        totalCount: 10,
        onTimeCount: 10,
        lastUpdatedAt: new Date(Date.now() - lapses + 30_000),
      },
    });
    const badges = async () => JSON.stringify(await list()).match(/"badge":"[^"]*"/g);
    expect(await badges()).toEqual(['"badge":"reliable"']);
    await settled();
    asked.length = 0;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    try {
      expect(await badges()).toEqual(['"badge":"unknown"']);
    } finally {
      vi.useRealTimers();
    }
    await settled();
    expect(rowReads().filter((sql) => /"(AttentionItem|ContactTrustScore)"/.test(sql))).toEqual([]);
  });

  it("drops the item of a calendar event that was deleted", async () => {
    const event = await prisma.calendarEvent.create({
      data: {
        userId,
        title: "Planning",
        provider: "GOOGLE",
        externalId: randomUUID(),
        sourceKey: "primary",
        startTime: new Date(),
        endTime: new Date(Date.now() + 3_600_000),
      },
    });
    await prisma.attentionItem.create({
      data: {
        userId,
        source: "CALENDAR_EVENT",
        sourceId: event.id,
        type: "MEETING_PREP",
        title: "Planning",
        tier: "PUSH",
      },
    });
    const shown = async () => JSON.stringify(await list()).includes("Planning");
    expect(await shown()).toBe(true);
    await prisma.calendarEvent.delete({ where: { id: event.id } });
    expect(await shown()).toBe(false);
  });

  it("keeps users and inboxes apart", async () => {
    await mail("Mine");
    await mail("Mine, second account", { linkedInboxAccountId: linked });
    await mail("Theirs", {}, other);
    const titles = async (inbox?: string, owner = userId) =>
      (await list(inbox, owner)).tiers.PUSH.map(({ title }) => title).sort();
    for (let round = 0; round < 2; round += 1) {
      expect(await titles()).toEqual(["Mine", "Mine, second account"]);
      expect(await titles("primary")).toEqual(["Mine"]);
      expect(await titles(linked)).toEqual(["Mine, second account"]);
      expect(await titles(undefined, other)).toEqual(["Theirs"]);
      expect(await titles(linked, other)).toEqual([]);
    }
  });

  it("two servers: neither shows an older list than the other gave", async () => {
    const server = async () => {
      vi.resetModules();
      const { firewallList: read } = await import("../routes/firewall.js");
      return async () => {
        const { tiers } = await read(userId, { reasonLanguage: "en", readOnly: true });
        return Object.entries(tiers)
          .flatMap(([lane, rows]) => rows.map(({ title }) => `${lane} ${title}`))
          .sort();
      };
    };
    const [a, b] = [await server(), await server()];
    const first = await mail("First");
    // Both hold the list; one serves for a while, then the other again.
    for (const read of [a, b]) expect(await read()).toEqual(["PUSH First"]);
    await mail("Second");
    await prisma.attentionItem.updateMany({
      where: { userId, sourceId: first.id },
      data: { tier: "INFO" },
    });
    for (const read of [b, a]) expect(await read()).toEqual(["INFO First", "PUSH Second"]);
    await prisma.attentionItem.updateMany({
      where: { userId, sourceId: first.id },
      data: { status: "RESOLVED" },
    });
    for (const read of [a, b, a]) expect(await read()).toEqual(["PUSH Second"]);
  });

  it("sees a change that another connection commits late", async () => {
    const early = await mail("Early");
    await list();
    await prisma.$transaction(async (tx) => {
      await tx.contactEngagementScore.create({
        data: {
          userId,
          contactEmail: "ann@northwind.example",
          outboundCount: 2,
          lastEngagedAt: new Date(),
        },
      });
      await prisma.emailMessage.update({ where: { id: early.id }, data: { isStarred: true } });
      await list();
    });
    const kept = await list();
    clearKeptRows();
    expect(kept).toEqual(await list());
  });
});
