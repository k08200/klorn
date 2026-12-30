/**
 * Where the value a mail changes stands in the mail's own file, and whether an
 * earlier file of the same conversation had the old value in the same line.
 * Read from the text already taken from the files; no model call. The old value
 * is shown as struck through only when an earlier file really had it there:
 * the mail's word for it is not enough.
 */

import type { ChangedClause } from "@klorn/contract";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";

/** Longer than this is a sentence, not a heading. */
const HEADING_MAX = 40;
/** A line read from a table or a badly read file can run on for pages. */
const LINE_MAX = 400;
/** Earlier files looked at, the newest first. */
const EARLIER_MAX = 10;

const linesOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The value as a whole: "30일" is not in "130일", nor "5%" in "2.5%". */
function valueAt(line: string, value: string): { at: number; length: number } | null {
  const words = value.trim().split(/\s+/).filter(Boolean).map(escapeRe).join("\\s*");
  if (!words) return null;
  const before = /^\d/.test(value.trim()) ? "(?<![\\d.,])" : "";
  const after = /\d$/.test(value.trim()) ? "(?![\\d]|[.,]\\d)" : "";
  const match = new RegExp(`${before}${words}${after}`).exec(line);
  return match ? { at: match.index, length: match[0].length } : null;
}

const around = (line: string, place: { at: number; length: number }) => ({
  before: line.slice(0, place.at),
  after: line.slice(place.at + place.length),
});

/** The first line of the file with the new value, with its heading. */
export function clauseWith(
  text: string,
  to: string,
): { heading: string | null; before: string; after: string } | null {
  const lines = linesOf(text);
  for (const [index, line] of lines.entries()) {
    if (line.length > LINE_MAX) continue;
    const place = valueAt(line, to);
    if (!place) continue;
    const above = index > 0 ? lines[index - 1] : null;
    return { heading: above && above.length <= HEADING_MAX ? above : null, ...around(line, place) };
  }
  return null;
}

/** Whether a line of the earlier file is the same clause, with the old value in it. */
export function hadBefore(
  earlier: string,
  clause: { before: string; after: string },
  from: string,
): boolean {
  return linesOf(earlier).some((line) => {
    const place = line.length > LINE_MAX ? null : valueAt(line, from);
    if (!place) return false;
    const rest = around(line, place);
    return rest.before === clause.before && rest.after === clause.after;
  });
}

export async function changedClauseFor(
  userId: string,
  email: { id: string; threadId: string | null; receivedAt: Date },
  change: { from: string; to: string } | null,
): Promise<ChangedClause | null> {
  if (!change) return null;
  const files = await prisma.emailAttachment.findMany({
    where: { userId, emailId: email.id, contentText: { not: null } },
    orderBy: { createdAt: "asc" },
    select: { id: true, contentText: true },
  });
  for (const file of files) {
    const clause = clauseWith(file.contentText ?? "", change.to);
    if (!clause) continue;
    // A clause of the value alone would match any line with the old one alone.
    const says = `${clause.before}${clause.after}`.trim() !== "";
    // Only files that can have the old value are read: the first word of it is in them as it is.
    const oldWord = change.from.trim().split(/\s+/)[0];
    const earlier =
      email.threadId && says && oldWord
        ? await prisma.emailAttachment.findMany({
            where: {
              userId,
              contentText: { contains: escapeLikePattern(oldWord) },
              email: { userId, threadId: email.threadId, receivedAt: { lt: email.receivedAt } },
            },
            orderBy: { createdAt: "desc" },
            take: EARLIER_MAX,
            select: { contentText: true },
          })
        : [];
    const had = earlier.some(({ contentText }) =>
      hadBefore(contentText ?? "", clause, change.from),
    );
    return { attachmentId: file.id, ...clause, to: change.to, from: had ? change.from : null };
  }
  return null;
}
