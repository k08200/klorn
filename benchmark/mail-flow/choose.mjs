/**
 * Which sentences of the mails stand in the reply. The letter is fixed sentences and quotes; what to
 * quote was worked out by rules until set 48, and on new mails they kept taking in chatter
 * or leaving out a fact. Now a reading picks sentences by number (CHOOSE_SYSTEM), and code copies them.
 *
 * So the model still writes no word of the reply: a number that is not on the list is nothing, the open
 * question always stays, and when the choice does not hold up the rules of reply-plan.mjs quote as before.
 * Whether a reply goes at all is settled before this and is not touched by it.
 */
import { ASKS_RE, BY_MAIL_RE, CANNOT_OPEN_RE, SUMMARY_RE, holds } from "./reply-plan.mjs";

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const CHOOSES = ["ask_again", "send_by_mail", "handover", "thanks"];
/** So many signs of quotes, at most; Korean and Chinese say the same in fewer. */
const MOST = { ask_again: 1500, send_by_mail: 1500, handover: 4500, thanks: 1300 };
const cjk = (s) => /[぀-ヿ一-鿿가-힯]/.test(s);

/** Line by line, so that an entry of a list stays one entry; its number and dot are not quoted. */
export function pieces(text) {
  return String(text)
    .split(/\n+/)
    .flatMap((line) => flat(line).replace(/^(?:[-·•*▪○●>]+|\(?\d{1,2}[.)]|[①-⑨])\s*/, "").split(/(?<=[。！？])\s*|(?<=[.!?~])\s+(?=\S)/))
    .map((x) => x.trim())
    .filter((x) => x.length >= 2 && /[\p{L}\p{N}]/u.test(x));
}

/** What a mail program or a desk puts around a mail: a line with a link, "reply above this line", a case number alone. */
const FRAME_RE = /https?:\/\/|<link>|unsubscribe|수신(?:을|거부)|발신 ?전용|(?:above|over) (?:this|the)[^.]{0,20} line|이 줄 위|此行之上|以上填写|@[\w-]+\.|\b(?:opening|office) hours\b|운영 ?시간|상담 ?시간|服务时间|服務時間/i;
const isFrame = (x) => FRAME_RE.test(x) || (x.length < 60 && !/[.!?。！？~]$/.test(x) && /(?:^|[\s·|#:：【\[])[A-Z0-9][A-Z0-9/-]*\d{3,}/i.test(x) && !/[다요]$/.test(x)) || /^[^.!?。！？]{0,50}(?:[·|｜]|님$|드림$|올림$)[^.!?。！？]{0,40}$/.test(x);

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
  // Numbered before anything is left out, so that a number always means the same sentence.
  const every = all.flatMap((m) => pieces(m.text).map((text) => ({ n: ++n, mail: m.id, dir: m.dir, at: m.at, text })));
  // For thanks: what stood in older mails is often overtaken by now.
  const last = new Set(["new", ...mails.filter((x) => x.dir === "in").slice(-2).map((x) => x.id)]);
  return every.filter((x) => !isFrame(x.text) && (plan.kind !== "thanks" || last.has(x.mail)));
}

/** Every entry with its numbers: a broken answer is asked for once more, not used in part. */
export const wellFormed = (reading) => Array.isArray(reading?.points) && reading.points.length > 0 && reading.points.every((p) => p && typeof p === "object" && Array.isArray(p.numbers));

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

const isAsked = (x) => ASKS_RE.test(x) || /알려 ?주|말씀해|알면 됩니다|궁금|let me know|tell me|need to know|\bwhether\b|告诉|告訴|请问|請問|想知道|麻烦看|麻煩看/i.test(x);
/** "May they print it there?" says nothing without the sentence before it. */
const LEANS_RE = /^(?:(?:and|or|but|so|then)\s+)?(?:(?:may|can|could|do|does|did|is|are|was|were|will|would|must|should|has|have)\s+)?(?:they|it|he|she|this|that|these|those|them|both)\b|^(?:그(?:것|거|분|쪽|건|게|때)|이(?:것|거|건|게)|그럼|그러면|그렇다면|둘 ?다)|^(?:它|他们|他們|她|他|这|這|那|还是|還是|如果(?:可以|不行|是|不是)|两个都|兩個都)/i;
const mustOf = (plan, pool) =>
  ["ask_again", "send_by_mail"].includes(plan.kind)
    ? pool.filter((x) => isAsked(x.text) && (plan.open ?? []).some((q) => q.mail === x.mail && (holds(q.words, x.text) || holds(x.text, q.words)) && (plan.kind === "ask_again" || /[?？]/.test(x.text)))).map((x) => x.n)
    : [];

const ORDERS_RE = /주세요|주십시오|\bplease\b|^请|^請|麻烦您|麻煩您/i;
/** Courtesy, the closing of the case, how it came about: nothing that stands as it is now. */
const BESIDE_RE = /죄송|사과|덕분|감사|고맙|고생|축하|기쁘|마음|(?:하실|해 ?주실|하셔야 할) (?:일|것)[은이]? ?(?:더 ?)?없|마무리 ?(?:해 ?두|했|지었)|마감했|완료 ?처리|마친 것으로|닫아 ?두|종료하|앞으로는|까닭|원인[은이]|찾았습니다|\b(?:sorry|apolog|thank|glad|pleasure|delighted|naturally|nothing (?:for you|you (?:need|have)|left for you|more (?:for you )?to do)|i (?:have|'ve) (?:marked|closed)|closing (?:the|this) case|you do not need|nothing left|ticket away|closing it|next (?:choir|customer|client|time))\b|抱歉|道歉|谢谢|謝謝|感谢|感謝|辛苦|高兴|高興|(?:不需要|不用|无需|無需)(?:您)?再|结案|結案|归档|歸檔|疏忽|以后|以後|改进|改進|原因(?:就)?是|建议|建議|到时候|到時候/i;
const TODAY_RE = /오늘|어제|오전|오후|방금|\b(?:today|yesterday|this (?:morning|afternoon)|just now|usually takes)\b|今天|昨天|今早|刚刚|剛剛/i;
const LATER_RE = /겠습니다|드릴게|예정|\b(?:will|'ll|going to)\b|[将將]|准备|準備/i;

/**
 * Puts the choice into the plan: plan.chosen = [{ mail, text }], sentences that stood apart joined with
 * dots. Returns false, and leaves the plan as it is, when the choice does not hold up.
 */
export function choose(plan, reading, { mail, mails }) {
  if (!wellFormed(reading)) return false;
  const pool = poolOf(plan, { mail, mails });
  // For thanks each matter has one line: the first that can stand.
  const stands = (x) => x && !/[?？]$/.test(x.text) && !ORDERS_RE.test(x.text) && !BESIDE_RE.test(x.text) && !(x.mail !== "new" && (LATER_RE.test(x.text) || TODAY_RE.test(x.text)));
  const said = (reading?.points ?? []).flatMap((p) => {
    const numbers = (p?.numbers ?? []).map(Number);
    return plan.kind === "thanks" ? numbers.filter((n) => stands(pool.find((x) => x.n === n))).slice(0, 1) : numbers;
  });
  let keep = pool.filter((x) => said.includes(x.n));
  if (!keep.length) return false;
  // "All three are finished: the tax is corrected, row F has ten seats, the payout is with you" says it all.
  const whole = plan.kind === "thanks" && keep.find((x) => (SUMMARY_RE.test(x.text) || /^정리하면|\bthe (?:two|three|four) things\b/i.test(x.text)) && (x.text.match(/[,，、;；:：]/g) ?? []).length >= 2);
  if (whole) keep = [whole];
  // A matter that no line can speak for would be missing in the list.
  else if (plan.kind === "thanks" && said.length < (reading?.points ?? []).length) return false;
  const must = mustOf(plan, pool);
  keep = pool.filter((x) => keep.includes(x) || must.includes(x.n));
  if (plan.kind !== "thanks")
    for (const x of [...keep]) {
      const before = pool[pool.indexOf(x) - 1];
      if (before?.mail === x.mail && LEANS_RE.test(x.text) && !keep.includes(before)) keep.push(before);
    }
  keep = pool.filter((x) => keep.includes(x));
  const size = keep.reduce((sum, x) => sum + x.text.length * (cjk(x.text) ? 2.5 : 1), 0);
  if (size > MOST[plan.kind]) return false;
  if (plan.kind === "handover") {
    const story = [...new Set(pool.map((x) => x.mail))];
    const first = pool.find((x) => x.dir === "out")?.mail;
    const lastIn = story.filter((id) => pool.find((x) => x.mail === id).dir === "in").at(-1);
    // How it began and where the company left it: without these the story helps nobody.
    for (const id of [first, lastIn]) if (id && !keep.some((x) => x.mail === id)) return false;
  }
  if (plan.kind === "send_by_mail" && plan.site) {
    // Every reason why it does not open belongs to the reason, the rest to the question.
    keep = keep.filter((x) => !holds(plan.site.words, x.text));
    // That it should come by mail is said by the fixed sentence. A mail that asks nothing else is not quoted.
    keep = keep.filter((x) => !BY_MAIL_RE.test(x.text) && !(x.mail === plan.site.mail && CANNOT_OPEN_RE.test(x.text)));
    const asks = new Set([...keep.filter((x) => isAsked(x.text)).map((x) => x.mail), ...(plan.open ?? []).filter((q) => !BY_MAIL_RE.test(q.words)).map((q) => q.mail)]);
    keep = keep.filter((x) => asks.has(x.mail));
    if (!keep.length && plan.there) {
      // A result waits there and no question of theirs: what their own mail says of it is named.
      plan.open = [];
      plan.about = plan.there;
      return true;
    }
  }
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
