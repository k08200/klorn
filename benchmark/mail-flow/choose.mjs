/**
 * Which sentences of the mails stand in the reply. The letter is fixed sentences and quotes; what to
 * quote was worked out by rules until set 48, and on new mails they kept taking in chatter
 * or leaving out a fact. Now a reading picks sentences by number (CHOOSE_SYSTEM), and code copies them.
 *
 * So the model still writes no word of the reply: a number that is not on the list is nothing, the open
 * question always stays, and when the choice does not hold up the rules of reply-plan.mjs quote as before.
 * Whether a reply goes at all is settled before this and is not touched by it.
 */
import { holds } from "./reply-plan.mjs";

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const CHOOSES = ["ask_again", "send_by_mail", "handover", "thanks"];
/** So many signs of quotes, at most; Korean and Chinese say the same in fewer. */
const MOST = { ask_again: 900, send_by_mail: 900, handover: 3200, thanks: 1100 };
const cjk = (s) => /[぀-ヿ一-鿿가-힯]/.test(s);

/** Line by line, so that an entry of a list stays one entry; its number and dot are not quoted. */
export function pieces(text) {
  return String(text)
    .split(/\n+/)
    .flatMap((line) => flat(line).replace(/^(?:[-·•*▪○●>]+|\(?\d{1,2}[.)]|[①-⑨])\s*/, "").split(/(?<=[。！？])\s*|(?<=[.!?~])\s+(?=\S)/))
    .map((x) => x.trim())
    .filter((x) => x.length >= 2 && /[\p{L}\p{N}]/u.test(x));
}

/** The sentences to choose from, numbered over all mails. */
export function poolOf(plan, { mail, mails }) {
  const told = new Set((plan.steps ?? []).map((s) => s.mail));
  const from = {
    ask_again: (m) => plan.open?.some((q) => q.mail === m.id),
    send_by_mail: (m) => m.dir === "out",
    handover: (m) => told.has(m.id),
    thanks: (m) => m.dir === "in",
  }[plan.kind];
  if (!from) return [];
  const all = mails.filter(from).concat(plan.kind === "thanks" ? [{ id: "new", dir: "in", at: "", text: mail.body }] : []);
  let n = 0;
  return all.flatMap((m) => pieces(m.text).map((text) => ({ n: ++n, mail: m.id, dir: m.dir, at: m.at, text })));
}

/** The list as the model sees it. `must`: the numbers of the open question. */
export function listFor(plan, pool) {
  const must = mustOf(plan, pool);
  const ids = [...new Set(pool.map((x) => x.mail))];
  const lines = ids.map((id) => {
    const own = pool.filter((x) => x.mail === id);
    const head = id === "new" ? "the new mail of the company" : `${own[0].at.slice(0, 10)}, ${own[0].dir === "out" ? "the owner" : "the company"}`;
    return `[${head}]\n${own.map((x) => `${x.n}. ${x.text}`).join("\n")}`;
  });
  return { text: lines.join("\n\n"), must };
}

const mustOf = (plan, pool) =>
  ["ask_again", "send_by_mail"].includes(plan.kind)
    ? pool.filter((x) => (plan.open ?? []).some((q) => q.mail === x.mail && (holds(q.words, x.text) || holds(x.text, q.words)) && (plan.kind === "ask_again" || /[?？]/.test(x.text)))).map((x) => x.n)
    : [];

const ORDERS_RE = /주세요|주십시오|\bplease\b|^请|^請|麻烦您|麻煩您/i;
const LATER_RE = /겠습니다|드릴게|예정|\b(?:will|'ll|going to)\b|[将將]|准备|準備/i;

/**
 * Puts the choice into the plan: plan.chosen = [{ mail, text }], sentences that stood apart joined with
 * dots. Returns false, and leaves the plan as it is, when the choice does not hold up.
 */
export function choose(plan, reading, { mail, mails }) {
  const pool = poolOf(plan, { mail, mails });
  const said = (reading?.points ?? []).flatMap((p) => p?.numbers ?? []).map(Number);
  let keep = pool.filter((x) => said.includes(x.n));
  if (plan.kind === "thanks") keep = keep.filter((x) => !/[?？]$/.test(x.text) && !ORDERS_RE.test(x.text) && !(x.mail !== "new" && LATER_RE.test(x.text)));
  if (!keep.length) return false;
  const must = mustOf(plan, pool);
  keep = pool.filter((x) => keep.includes(x) || must.includes(x.n));
  const size = keep.reduce((sum, x) => sum + x.text.length * (cjk(x.text) ? 2.5 : 1), 0);
  if (size > MOST[plan.kind]) return false;
  if (plan.kind === "handover") {
    const story = [...new Set(pool.map((x) => x.mail))];
    const first = pool.find((x) => x.dir === "out")?.mail;
    const lastIn = story.filter((id) => pool.find((x) => x.mail === id).dir === "in").at(-1);
    // How it began and where the company left it: without these the story helps nobody.
    for (const id of [first, lastIn]) if (id && !keep.some((x) => x.mail === id)) return false;
  }
  if (plan.kind === "send_by_mail" && plan.site) keep = keep.filter((x) => !holds(plan.site.words, x.text));
  if (!keep.length) return false;
  const ids = [...new Set(keep.map((x) => x.mail))];
  plan.chosen = plan.kind === "thanks"
    ? keep.map((x) => ({ mail: x.mail, text: x.text }))
    : ids.map((id) => {
        const own = keep.filter((x) => x.mail === id);
        return { mail: id, text: own.map((x, i) => (i && x.n !== own[i - 1].n + 1 ? `… ${x.text}` : x.text)).join(" ").replace(/([。！？])\s+(?!…)/g, "$1") };
      });
  return true;
}
