import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof that the raw query of quote-request-wide-search.ts names
// the mails the Prisma filter it stands for names. Skipped unless
// KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { prisma } from "../db.js";
import { wideQuoteMatch } from "../mail/quote-request-shortlist.js";
import { wideShortlistIds } from "../mail/quote-request-wide-search.js";
import { loadRequestCases, mailText } from "./fixtures/quote-request/harness.js";

const describePg = url ? describe : describe.skip;
const userId = `wide-${randomUUID()}`;
const receivedAt = new Date("2026-12-07T17:00:00Z");
const DAY_MS = 86_400_000;
const since = new Date(+receivedAt - DAY_MS);

beforeAll(async () => {
  if (!url) return;
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
  const mail = (id: string, extra: object) => ({
    id: `${userId}-${id}`,
    gmailId: id,
    userId,
    from: "Pat <pat@example.com>",
    to: "me@example.com",
    subject: "Hello",
    body: "What would that be?",
    receivedAt,
    ...extra,
  });
  await prisma.emailMessage.createMany({
    data: [
      ...(["mixed", "blind1"] as const).flatMap((set) =>
        loadRequestCases(set).map((item) => mail(item.id, mailText(item))),
      ),
      mail("bulk", { listUnsubscribeUrl: "https://example.com/u" }),
      mail("old", { receivedAt: new Date(+since - DAY_MS) }),
      mail("no-body", { body: null, subject: "RATE CARD", snippet: null }),
    ],
  });
});
afterAll(async () => {
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describePg("the wider shortlist query", () => {
  it("names the mails the filter names, within the window and without bulk mail", async () => {
    const byFilter = await prisma.emailMessage.findMany({
      where: { userId, receivedAt: { gte: since }, listUnsubscribeUrl: null, ...wideQuoteMatch },
      select: { id: true },
    });
    const ids = (rows: Array<{ id: string }>) => rows.map(({ id }) => id).sort();
    const found = ids(await wideShortlistIds(userId, since, undefined, 5_000));
    expect(found).toEqual(ids(byFilter));
    expect(found.length).toBeGreaterThan(100);
    expect(found).toContain(`${userId}-no-body`);
    expect(await wideShortlistIds(userId, since, undefined, 7)).toHaveLength(7);
  });

  it("reads only rows written since the given time", async () => {
    const later = new Date(Date.now() + DAY_MS);
    expect(await wideShortlistIds(userId, since, later, 5_000)).toEqual([]);
  });
});
