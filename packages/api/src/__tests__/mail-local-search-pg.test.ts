/**
 * Real-Postgres proof that the faster forms of a search word (LIKE for writing
 * without upper and lower case, COLLATE "C" for plain ASCII) find exactly the
 * mails that ILIKE finds. Every mail here is made up.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { likeContainsPattern } from "../db-like.js";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { pageEmailIdsInLane } from "../judge/email-lanes.js";
import { mailQueryConditionsSql } from "../mail/mail-local-search.js";

const describePg = url ? describe : describe.skip;
const db = new PrismaClient();
const userId = randomUUID();

const PIECES = [
  "Invoice",
  "INVOICE",
  "invoice",
  "İnvoice",
  "ınvoice",
  "Istanbul",
  "İSTANBUL",
  "ıstanbul",
  "Kelvin",
  "\u212aelvin",
  "KELVIN",
  "Straße",
  "STRASSE",
  "STRAẞE",
  "Café",
  "CAFÉ",
  "cafe\u0301",
  "견적서",
  "견적",
  "見積書",
  "请款单",
  "ミツモリ",
  "ﾐﾂﾓﾘ",
  "データ",
  "ａｂｃ",
  "ＡＢＣ",
  "ABC",
  "abc",
  "50%",
  "50% off",
  "505",
  "first_last",
  "firstXlast",
  "back\\slash",
  "Ünal",
  "ünal",
  "Σίσυφος",
  "ΣΊΣΥΦΟΣ",
  "Счёт",
  "СЧЁТ",
  "견적ABC",
  "견적abc",
  "①",
  "Ⅳ",
  "ⅳ",
  "K-9",
  "ki",
  "Kİ",
  "\u212aI",
  "🙂",
];
const WORDS = [
  ...PIECES,
  "i",
  "I",
  "k",
  "K",
  "İ",
  "ı",
  "\u212a",
  "ß",
  "ss",
  "%",
  "_",
  "\\",
  "50%_",
  "%%",
  "0",
  "-",
  "'",
  '"',
  "견",
  "적서",
  "積",
  "ー",
  "é",
  "e",
  "s",
  "no such word",
  "a b",
  "ice 견",
];

const parsed = (over: object) =>
  ({
    from: [],
    to: [],
    subject: [],
    text: [],
    accounts: [],
    ...over,
  }) as unknown as Parameters<typeof mailQueryConditionsSql>[0];

async function found(conditions: Prisma.Sql[]): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT e."id" FROM "EmailMessage" e
    WHERE e."userId" = ${userId} AND ${Prisma.join(conditions, " AND ")} ORDER BY e."id"`;
  return rows.map((r) => r.id);
}
const old = (column: string, word: string) =>
  Prisma.sql`${Prisma.raw(column)} ILIKE ${likeContainsPattern(word)}`;
const oldAny = (columns: string[], word: string) =>
  Prisma.join(
    columns.map((c) => old(c, word)),
    " OR ",
  );
const oldText = (word: string) =>
  Prisma.sql`(${oldAny(
    ['e."subject"', 'e."from"', 'e."snippet"', 'e."body"', 'e."summary"'],
    word,
  )} OR EXISTS (SELECT 1 FROM "EmailAttachment" x WHERE x."emailId" = e."id" AND (${oldAny(
    ['x."filename"', 'x."summary"', 'x."contentText"'],
    word,
  )})))`;

describePg("search words (Postgres)", () => {
  beforeAll(async () => {
    await db.user.create({ data: { id: userId, email: `${userId}@example.com` } });
    // Each piece once in each field, alone among fillers; summary and body also stay NULL.
    const fields = ["subject", "from", "to", "cc", "snippet", "body", "summary", "file"] as const;
    for (const [n, piece] of PIECES.entries()) {
      for (const field of fields) {
        const id = randomUUID();
        const text = n % 2 ? `~~${piece}~~` : piece;
        await db.emailMessage.create({
          data: {
            id,
            userId,
            gmailId: id,
            from: "~",
            to: "~",
            subject: "~",
            receivedAt: new Date(),
            ...(field === "file" ? {} : { [field]: text }),
          },
        });
        if (field === "file") {
          const part = ["filename", "summary", "contentText"][n % 3];
          await db.emailAttachment.create({
            data: {
              userId,
              emailId: id,
              gmailAttachmentId: id,
              filename: "~",
              mimeType: "text/plain",
              size: 1,
              [part]: text,
            },
          });
        }
      }
    }
  });
  afterAll(async () => {
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  });

  it("finds the same mails as ILIKE, in every field and for every kind of word", async () => {
    let hits = 0;
    for (const word of WORDS) {
      const now = await found(mailQueryConditionsSql(parsed({ text: [word] })));
      expect(now, `text ${word}`).toEqual(await found([oldText(word)]));
      hits += now.length;
      // The lists' plain `search=` goes the same way (judge/email-lanes.ts).
      const lane = await pageEmailIdsInLane({
        userId,
        scope: { kind: "all" },
        lane: "QUEUE",
        search: word,
        skip: 0,
        take: 10_000,
      });
      expect([...lane.ids].sort(), `list ${word}`).toEqual([...now].sort());
      expect(lane.total, `list total ${word}`).toBe(now.length);
      expect(
        await found(mailQueryConditionsSql(parsed({ from: [word], subject: [] }))),
        `from ${word}`,
      ).toEqual(await found([old('e."from"', word)]));
      expect(await found(mailQueryConditionsSql(parsed({ to: [word] }))), `to ${word}`).toEqual(
        await found([Prisma.sql`(${oldAny(['e."to"', 'e."cc"'], word)})`]),
      );
      expect(
        await found(mailQueryConditionsSql(parsed({ subject: [word] }))),
        `subject ${word}`,
      ).toEqual(await found([old('e."subject"', word)]));
      expect(
        await found(mailQueryConditionsSql(parsed({ text: [`-${word}`] }))),
        `without ${word}`,
      ).toEqual(await found([Prisma.sql`NOT (${oldAny(['e."subject"', 'e."body"'], word)})`]));
    }
    expect(hits).toBeGreaterThan(500);
  }, 120_000);

  it("knows every character that would make a faster form answer differently", async () => {
    // ILIKE compares lower(text) with lower(word), one character at a time.
    const odd = await db.$queryRaw<{ n: number }[]>`
      SELECT n FROM generate_series(128, 1114111) n
      WHERE n NOT BETWEEN 55296 AND 57343 AND lower(chr(n)) ~ '^[ -~]'`;
    expect(odd.map((r) => r.n)).toEqual([0x130, 0x212a]);
    const noCase = Array.from({ length: 0x110000 }, (_, n) => n).filter(
      (n) =>
        n > 127 &&
        (n < 0xd800 || n > 0xdfff) &&
        /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(
          String.fromCodePoint(n),
        ),
    );
    const folding = await db.$queryRaw<{ n: number }[]>`
      SELECT n FROM generate_series(128, 1114111) n
      WHERE n NOT BETWEEN 55296 AND 57343 AND lower(chr(n)) <> chr(n)
        AND (n = ANY(${noCase}) OR ascii(lower(chr(n))) = ANY(${noCase}))`;
    expect(folding).toEqual([]);
  }, 60_000);
});
