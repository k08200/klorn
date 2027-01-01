// @ts-nocheck: a port, kept word for word so that later changes carry over file by file.
// Source: benchmark/mail-flow/their-words.mjs of the mail-flow benchmark. Changed: the formatting only.
// person.ts holds the types and the product's own part.
/**
 * What a person changes in a reply, and what is learned from it. An edit is no "no": it shows how
 * it should have been. Code compares the two texts, sentence by sentence.
 *
 *   tone   only the wording differs. The AI goes on answering, from now on in their words.
 *   wrong  a number, a day, a quote or a name differs: the reply was wrong. The next one of that
 *          kind to that house is shown first, and once it is sent as written it goes alone again.
 */
const flat = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
/** Lines are kept apart: a greeting has no full stop. */
const pieces = (text) =>
  String(text ?? "")
    .split(/\n+/)
    .flatMap((line) => flat(line).split(/(?<=[。！？][”"』」]?)(?![”"』」])\s*|(?<=[.!?~][”"’)]?)\s+/))
    .map(flat)
    .filter(Boolean);
/** It says something about the matter: never learned as a manner of speaking. */
const FACT_RE = /\d|[“”"「」『』]|https?:|[\w.+-]+@|[€$£¥₩]/;
const factsIn = (text) =>
  (flat(text).match(/\d[\d.,:/-]*\d|\d|[“"「『][^”"」』]*[”"」』]|[\w.+-]+@[\w.-]+\w/g) ?? [])
    .sort()
    .join("|");

/** The pairs [ours, theirs] of what was rewritten; theirs is "" when it was left out. */
export function rewritten(before, after) {
  const [a, b] = [pieces(before), pieces(after)];
  const out = [];
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    const at = b.indexOf(a[i], j);
    if (at >= 0) {
      j = at + 1;
      continue;
    }
    // What stands in its place: all of theirs up to the next sentence that both have.
    const next =
      a
        .slice(i + 1)
        .map((x) => b.indexOf(x, j))
        .find((k) => k >= 0) ?? b.length;
    const gone = a.slice(i).findIndex((x) => b.indexOf(x, j) >= 0);
    const ours = a.slice(i, gone < 0 ? a.length : i + gone);
    out.push([ours.join(" "), b.slice(j, next).join(" ")]);
    i += ours.length - 1;
    j = next;
  }
  return out;
}

export function whatChanged(before, after) {
  if (flat(before) === flat(after)) return { did: "sent_as_written", pairs: [] };
  if (factsIn(before) !== factsIn(after))
    return { did: "changed_content", because: "wrong", pairs: [] };
  const pairs = rewritten(before, after).filter(
    ([ours, theirs]) => ours && !FACT_RE.test(ours) && !FACT_RE.test(theirs),
  );
  // A sentence of their own beside ours says something that we did not: they wanted more in it.
  const added = pieces(after).length - pieces(before).length;
  if (added > 1) return { did: "changed_content", because: "wrong", pairs: [] };
  return { did: "changed_tone", because: "tone", pairs };
}

const LONGEST = 200;
/**
 * The person's own sentences, from their edits: [{ at, address, lang, pairs }]. Seen once it holds for that
 * address, seen at two for everybody. The newest wins.
 */
export function theirWords(edits, { address, lang }) {
  const own = new Map();
  const all = new Map();
  for (const e of [...edits].sort((x, y) => x.at - y.at)) {
    if (e.lang !== lang) continue;
    for (const [ours, theirs] of e.pairs) {
      if (theirs.length > LONGEST || FACT_RE.test(theirs)) continue;
      if (e.address.toLowerCase() === address.toLowerCase()) own.set(ours, theirs);
      const seen = all.get(ours) ?? [];
      all.set(ours, [...seen, { theirs, address: e.address.toLowerCase() }]);
    }
  }
  const words = new Map();
  for (const [ours, seen] of all) {
    const { theirs } = seen.at(-1);
    if (new Set(seen.filter((x) => x.theirs === theirs).map((x) => x.address)).size >= 2)
      words.set(ours, theirs);
  }
  return new Map([...words, ...own]);
}

/** The finished reply in their words. What holds a fact is left as the checks have seen it. */
export function inTheirWords(text, words) {
  let out = text;
  for (const [ours, theirs] of words) {
    const at = out.replace(/[ \t]+/g, " ");
    if (at.includes(ours)) out = at.replace(ours, () => theirs);
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Asked once after "don't send", in the same place. The answer says what is learned. */
export const WHY_NOT = {
  ko: {
    text: "왜 보내지 않으셨나요?",
    answers: [
      ["내용이 틀렸어요", "wrong"],
      ["답장이 필요 없어요", "not_needed"],
      ["여기는 제가 직접 쓸게요", "mine_to_write"],
    ],
  },
  en: {
    text: "Why not?",
    answers: [
      ["Something in it was wrong", "wrong"],
      ["No reply was needed", "not_needed"],
      ["I write to them myself", "mine_to_write"],
    ],
  },
  zh: {
    text: "为什么不发送？",
    answers: [
      ["内容有误", "wrong"],
      ["不需要回复", "not_needed"],
      ["这里我自己写", "mine_to_write"],
    ],
  },
};
