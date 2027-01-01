/**
 * How the four states (mine, waiting, see, done) become each person's own. For every account, and
 * without a switch. It replaces `ownState` in personal.mjs.
 *
 * WHERE IT LEARNS FROM  Nobody has to sort mail. When the AI is not sure it asks one short
 *   question in a notice ("is this yours to do?"), and the answer teaches it. So does a mail that
 *   the person moves, and one where they do what the AI expected.
 *
 * WHEN IT WAS WRONG  It does not stop: it learns what it had missed.
 *   1. The same again is right from the next mail on: the last word at the nearest point holds.
 *   2. It looks for the difference between the mails it had right and the one it had wrong: does
 *      this one ask something, name money, name a day, carry a file, come from somebody the person
 *      writes with? If one of these parts them, the rule becomes two rules.
 *   3. What holds elsewhere stays. One exception at one shop says nothing of the others.
 *
 * ONTOLOGY  address < company < everybody, and situation (situations.mjs) at each of them.
 *
 * WHAT NOTHING MOVES  A sender that is not verified; mail about safety or money that needs the
 *   person is never put out of sight; `waiting` is a fact (who wrote last), not a taste.
 */
import { NEVER_HIDDEN, companyOf } from "./personal.mjs";

export const STATES = ["mine", "waiting", "see", "done"];
/** Out of sight means: nobody is told that there is something to do. */
const QUIET = ["see", "done"];
const DAY = 86_400_000;
export const HALF_LIFE_DAYS = 180;

/** What can part two mails of one kind from one house. Code sees each of them in the mail. */
export const SIGNS = ["asks", "money", "day", "file", "knows"];
const ASKS_RE = /[?？]|\b(?:please|could you|can you|let (?:me|us) know|reply|confirm|sign|approve)\b|주세요|주시|부탁|바랍니다|회신|확인해|승인|서명|请|麻烦|回复|確認|确认|签/i;
const MONEY_RE = /(?:[$€£¥₩]|\b(?:usd|eur|gbp|krw)\b) ?\d|\d[\d,.]* ?(?:원|元|dollars?|euros?|won|만 ?원)/i;
const DAY_RE = /\b(?:today|tonight|tomorrow|by (?:mon|tues|wednes|thurs|fri|satur|sun)day|deadline|due)\b|\b\d{1,2} ?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|오늘|내일|까지|마감|\d{1,2}월 ?\d{1,2}일|今天|明天|截止|之前|\d{1,2}月\d{1,2}[日号]/i;
/** knows: the person has written to this address before. file: a file hangs on the mail. */
export function signsOf({ subject = "", body = "" }, { knows = false, file = false } = {}) {
  const t = `${subject}\n${body}`;
  return { asks: ASKS_RE.test(t), money: MONEY_RE.test(t), day: DAY_RE.test(t), file, knows };
}

/**
 * From the particular to the general. `need`: how much must speak for it there; `houses`: at how
 * many companies it must have been seen.
 */
const pointsOf = ({ address, situation }) => {
  const a = address.toLowerCase();
  return [
    { level: "address", at: (e) => e.address.toLowerCase() === a && e.situation === situation, need: 1, houses: 1 },
    { level: "company", at: (e) => companyOf(e.address) === companyOf(a) && e.situation === situation, need: 2, houses: 1 },
    { level: "everybody", at: (e) => e.situation === situation, need: 3, houses: 3 },
  ];
};

const weightOf = (e, now) => 0.5 ** ((now - e.at) / (HALF_LIFE_DAYS * DAY));
const sum = (list, now) => list.reduce((n, e) => n + weightOf(e, now), 0);
const housesOf = (list) => new Set(list.map((e) => companyOf(e.address))).size;

/** The one sign that parts the lessons into groups that each say one thing. Null when none does. */
export function partedBy(lessons, mail) {
  if (new Set(lessons.map((e) => e.state)).size < 2) return null;
  for (const sign of SIGNS) {
    if (lessons.some((e) => e.signs?.[sign] === undefined)) continue;
    const [yes, no] = [lessons.filter((e) => e.signs[sign]), lessons.filter((e) => !e.signs[sign])];
    if (!yes.length || !no.length) continue;
    if ([yes, no].every((g) => new Set(g.map((e) => e.state)).size === 1)) return { sign, group: mail.signs[sign] ? yes : no };
  }
  return null;
}

/** What the lessons of one point say of this mail. */
function saysAt(point, lessons, mail, now) {
  const here = lessons.filter(point.at);
  if (!here.length) return null;
  const parted = partedBy(here, mail);
  const group = parted?.group ?? here;
  const last = group.at(-1);
  // All say one thing: that. They differ and no sign parts them: the newest word of an address
  // holds for it; of a company or of everybody it says too little.
  const agree = group.every((e) => e.state === last.state);
  if (!agree && point.level !== "address") return null;
  const weight = sum(group.filter((e) => e.state === last.state), now);
  const old = weight < point.need * 0.25;
  if (group.length < point.need || housesOf(group) < point.houses || old) return null;
  return { state: last.state, level: point.level, sign: parted?.sign ?? null, sure: agree };
}

/**
 * The state for this person.
 *  mail: { address, situation, state, signs, verified, unsure }: `state` is what the common
 *        standard says, `unsure` whether its readings were in doubt.
 *  lessons: [{ at, address, situation, signs, state }], what the person said or did.
 * Returns { state, by: "standard" | "person" | "limit", ask, because }.
 */
export function stateFor(mail, lessons, now) {
  const own = { state: mail.state, by: "standard", ask: false, because: null };
  if (!mail.verified) return own;
  const before = lessons.filter((e) => e.at <= now).sort((a, b) => a.at - b.at);
  // Who wrote last is no matter of taste. What the person has answered is for the facts to say.
  if (mail.state === "waiting") return own;
  const learned = pointsOf(mail).map((p) => saysAt(p, before, mail, now)).find(Boolean);
  if (learned) {
    if (QUIET.includes(learned.state) && NEVER_HIDDEN.includes(mail.situation) && mail.state === "mine")
      return { ...own, by: "limit", because: "safety or money: it stays in sight" };
    return { state: learned.state, by: "person", ask: !learned.sure, because: `${learned.level}${learned.sign ? `, ${learned.sign}` : ""}` };
  }
  // In doubt it is theirs until they say otherwise, and they are asked.
  return mail.unsure ? { ...own, state: "mine", ask: true } : own;
}

/** At most this many questions a day; the rest waits in the list without a sound. */
export const ASKS_A_DAY = 3;
/** Which of the doubtful mails to ask about: one of each kind, the one that teaches most first. */
export function toAsk(doubtful, askedToday) {
  const seen = new Set();
  const worth = (m) => doubtful.filter((x) => x.situation === m.situation).length;
  return [...doubtful]
    .sort((a, b) => worth(b) - worth(a))
    .filter((m) => {
      const key = `${companyOf(m.address)}|${m.situation}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, Math.max(0, ASKS_A_DAY - askedToday));
}

/** The question and its answers, each with the state it teaches. */
export const QUESTION = {
  ko: (who) => ({ text: `${who}에서 온 메일, 직접 하실 일인가요?`, answers: [["제가 할게요", "mine"], ["보기만 할게요", "see"], ["끝난 일이에요", "done"]] }),
  en: (who) => ({ text: `A mail from ${who}: is this for you to do?`, answers: [["Yes, mine", "mine"], ["Just to read", "see"], ["It is done", "done"]] }),
  zh: (who) => ({ text: `${who} 发来的邮件，需要您来处理吗？`, answers: [["我来处理", "mine"], ["看看就好", "see"], ["已经完成", "done"]] }),
};
/** Said after an answer, so that the person sees that it was learned, and can take it back. */
export const LEARNED = {
  ko: (who, state) => `알겠습니다. 다음부터 ${who}에서 오는 이런 메일은 '${{ mine: "내 일", see: "보기만", done: "끝" }[state]}'(으)로 둘게요.`,
  en: (who, state) => `Got it. From now on, mail like this from ${who} goes to "${{ mine: "For you", see: "To read", done: "Done" }[state]}".`,
  zh: (who, state) => `好的。以后 ${who} 发来的这类邮件会放到“${{ mine: "需要我处理", see: "仅供查看", done: "已完成" }[state]}”。`,
};
