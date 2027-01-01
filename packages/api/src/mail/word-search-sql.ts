/**
 * One searched word as SQL, for every search over the mail in our own database:
 * the search field (mail-local-search.ts) and the lists' plain `search=`
 * (judge/email-lanes.ts). In a file of its own because the first of them imports the second.
 */

import { Prisma } from "@prisma/client";
import { likeContainsPattern } from "../db-like.js";

// ILIKE lowers every character by the database's language rules, for each mail
// again. Most words do not need that; the answers stay the same
// (mail-local-search-pg.test.ts tries every character there is).
/** Korean, Chinese, Japanese, digits and signs: they have no upper and lower case. */
const NO_CASE =
  /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\x20-@[-`{-~]+$/u;
const ASCII = /^[\x20-~]+$/;

/** `column` contains `value`, upper and lower case alike. */
export function containsSql(column: Prisma.Sql, value: string): Prisma.Sql {
  if (NO_CASE.test(value)) return Prisma.sql`${column} LIKE ${likeContainsPattern(value)}`;
  if (!ASCII.test(value)) return Prisma.sql`${column} ILIKE ${likeContainsPattern(value)}`;
  const plain = Prisma.sql`${column} COLLATE "C" ILIKE ${likeContainsPattern(value)}`;
  // Two letters outside ASCII have an ASCII letter as their lower case: the Turkish
  // capital I with a dot, and the Kelvin sign. A text with one is asked the old way too.
  const odd = [/i/i.test(value) ? "\u0130" : "", /k/i.test(value) ? "\u212a" : ""].filter(Boolean);
  if (odd.length === 0) return plain;
  const hasOdd = odd.map((v) => Prisma.sql`${column} LIKE ${likeContainsPattern(v)}`);
  return Prisma.sql`(${plain} OR ((${Prisma.join(hasOdd, " OR ")}) AND ${column} ILIKE ${likeContainsPattern(value)}))`;
}

const TEXT_COLUMNS = ["subject", "from", "snippet", "body", "summary"].map((c) =>
  Prisma.raw(`e."${c}"`),
);
const FILE_COLUMNS = ["filename", "summary", "contentText"].map((c) => Prisma.raw(`x."${c}"`));
const anyContains = (columns: Prisma.Sql[], value: string) =>
  Prisma.join(
    columns.map((c) => containsSql(c, value)),
    " OR ",
  );

/** A free word over the same fields as the list's plain `search=`. */
export function textMatchSql(value: string): Prisma.Sql {
  return Prisma.sql`(
    ${anyContains(TEXT_COLUMNS, value)}
    OR EXISTS (
      SELECT 1 FROM "EmailAttachment" x
      WHERE x."emailId" = e."id" AND (${anyContains(FILE_COLUMNS, value)})
    )
  )`;
}
