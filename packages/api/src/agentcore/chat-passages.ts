/**
 * The sentences of a mail a question needs, word for word.
 *
 * Code picks them, so nothing is retold and nothing invented: a line counts for the
 * words of the question it holds, and more when it also states a date, a time or an
 * amount. Its neighbours come along, because "그날" or "that price" stands beside it.
 */

const DATE_OR_AMOUNT =
  /\d{1,2}\s*[:：]\s*\d{2}|\d{1,4}\s*[-/.년年]\s*\d{1,2}|\d{1,2}\s*[월月日일시時点點]|(?:[$€£¥₩]|USD|KRW|CNY|RMB)\s*\d|\d[\d,.]*\s*(?:원|만원|元|달러|dollars?|won|%|USD|KRW)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|[월화수목금토일]요일|(?:星期|周)[一二三四五六日天]|오전|오후|上午|下午/i;

export interface Passages {
  quotes: string[];
  /** Something of the mail is not in the quotes. */
  more: boolean;
}

/** One searched thing in all its words, ready to test a line. */
export type WordTest = (line: string) => boolean;

const fold = (text: string) => text.normalize("NFKC").toLowerCase();

export function wordTests(groups: readonly (readonly string[])[]): WordTest[] {
  return groups.map((group) => {
    const words = group.map(fold);
    return (line) => {
      const folded = fold(line);
      return words.some((word) => folded.includes(word));
    };
  });
}

/** Lines, and long ones cut at the end of a sentence. */
function pieces(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) =>
      line.length <= 240 ? [line] : (line.match(/[^.!?。！？]+(?:[.!?。！？]+|$)\s*/g) ?? [line]),
    )
    .map((piece) => piece.trim())
    .filter((piece) => /[\p{L}\p{N}]/u.test(piece));
}

const MAX_PIECE = 400;

/**
 * At most `budget` characters of `text`. A short mail comes whole. Without any hit
 * it is the beginning: there a mail says what it wants.
 */
export function passagesOf(text: string, tests: readonly WordTest[], budget: number): Passages {
  if (text.length <= budget) return { quotes: text.trim() ? [text.trim()] : [], more: false };
  const lines = pieces(text).map((line) => line.slice(0, MAX_PIECE));
  const scores = lines.map((line, i) => {
    const hits = tests.filter((test) => test(line)).length;
    const states = DATE_OR_AMOUNT.test(line);
    // The first lines carry the matter of a mail even without its words.
    return hits * 3 + (states ? 2 : 0) + (hits > 0 && states ? 2 : 0) + (i < 3 ? 1 : 0);
  });
  const near = scores.map(
    (score, i) => score + 0.4 * Math.max(scores[i - 1] ?? 0, scores[i + 1] ?? 0),
  );
  const order = near
    .map((score, i) => ({ score, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const taken = new Set<number>();
  let left = budget;
  for (const { score, i } of order) {
    if (score <= 0) break;
    if (lines[i].length + 1 > left) continue;
    taken.add(i);
    left -= lines[i].length + 1;
  }
  const quotes: string[] = [];
  let last = -2;
  for (const i of [...taken].sort((a, b) => a - b)) {
    if (i === last + 1) quotes[quotes.length - 1] += `\n${lines[i]}`;
    else quotes.push(lines[i]);
    last = i;
  }
  return { quotes, more: taken.size < lines.length };
}
