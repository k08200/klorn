/**
 * The long mail that puts things side by side: what they said then, what they say now, what is still
 * without an answer, and what the owner would like, numbered. Situations 20 (asked three times), 24
 * (they contradict themselves) and 45 (it goes on although it was cancelled).
 *
 * It sets out the owner's case, so a person always sends it: nothing here goes alone. The model only
 * points at words in the mails (LETTER_SYSTEM); code checks that each of them stands there,
 * puts the days beside them and writes the rest in fixed sentences. It claims nothing that
 * no mail says, and it threatens with nothing.
 *
 * Two letters: `letter` for statements that do not fit (24, 45), `stillUnanswered` for a question asked
 * three times (20). The second needs no reading of its own: code counts the days it was asked.
 */
import { ASKS_RE, holds, inTraditional, mailsThatAsk, quoted, stillOpen, writesTraditional } from "./reply-plan.mjs";

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const MOST_POINTS = 4;
/** differs: two statements that do not fit. promise: a day that is over. goes_on: it was cancelled or settled. */
export const POINTS = ["differs", "promise", "goes_on"];
/** What is "gone on with" was ended or agreed before; a question or a thank-you is neither. */
const SETTLED_RE =
  /\b(?:cancel\w*|ends?|ended|terminat\w*|will not renew|won't renew|switched off|settled|clos\w+|confirm\w*|approved|agreed|refund\w*|paid|nothing to pay|free of charge|no (?:charge|cost|fee))\b|해지|취소|종료|끝나|끝났|갱신(?:되지|하지|은|이)? ?(?:않|안)|확인(?:했|되|드)|승인|환불|무상|무료|납부|완료|取消|退订|退訂|解约|解約|到期|结束|結束|关闭|關閉|不(?:再|会|會)|确认|確認|退款|免费|免費|已(?:办|辦|付)|賠償|赔偿/i;
const figuresIn = (s) => (flat(s).replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).filter((x) => x.length > 1);
/** The same sum or number on both sides and no other one: they say the same. */
const saysTheSame = (a, b) => {
  const [x, y] = [new Set(figuresIn(a)), new Set(figuresIn(b))];
  const big = [...x].filter((n) => n.length >= 3 && y.has(n));
  return big.length > 0 && [...y].filter((n) => n.length >= 3).every((n) => x.has(n));
};

const TEXT = {
  ko: {
    hello: (n) => (n ? `${n} 님, 안녕하세요.` : "안녕하세요."),
    about: (n) => `${n} 건으로 연락드립니다. `,
    why: "그동안 안내받은 내용이 서로 맞지 않아, 메일에 있는 그대로 정리해 드립니다.",
    whyOpen: "여러 번 여쭤봤지만 아직 답을 받지 못한 것이 있어, 한 번에 정리해 드립니다.",
    told: "안내받은 내용",
    asked: "아직 답을 받지 못한 질문",
    line: (d, q, mine) => `- ${d}, ${mine ? "제가 보낸 메일" : "받은 안내"}: “${q}”`,
    wants: "부탁드리는 것",
    differs: (a, b) => `${a} 안내와 ${b} 안내 중 어느 쪽이 맞는지, 왜 달라졌는지 알려 주세요.`,
    times: (days) => `아래 내용을 ${days.join(", ")}, 모두 ${days.length}번 여쭤봤지만 아직 답을 받지 못했습니다.`,
    person: "직접 답해 주실 수 있는 책임자분께 이 메일을 전달해 주세요.",
    when: "언제까지 답을 받을 수 있는지 날짜를 알려 주세요.",
    cannot: "답해 주실 수 없는 내용이라면 그 이유를 알려 주세요.",
    promise: (d) => `${d}에 약속하신 일이 어떻게 되었는지, 아직이라면 언제 되는지 날짜를 알려 주세요.`,
    goes_on: (d) => `${d}의 내용대로 처리되었는지 확인해 주시고, 아니라면 바로잡아 주세요.`,
    answer: (n) => (n > 1 ? "위에 적은 질문들에 하나씩 답해 주세요." : "위에 적은 질문에 답해 주세요."),
    confirm: "확인하신 결과를 이 메일에 답장으로 남겨 주세요.",
    end: "위 메일들은 모두 가지고 있으니 필요하시면 다시 보내 드리겠습니다. 이 일이 끝날 때까지 문의를 닫지 말아 주세요. 감사합니다.",
    bye: (o) => `${o} 드림`,
    day: (d) => `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`,
    today: "이번 메일",
  },
  en: {
    hello: (n) => (n ? `Hello ${n},` : "Hello,"),
    about: (n) => `I'm writing about ${n}. `,
    why: "What I have been told does not fit together, so here it is side by side, in the words of the mails.",
    whyOpen: "I have asked several times and am still missing an answer, so here is everything in one place.",
    told: "What I was told",
    asked: "What I asked and have had no answer to",
    line: (d, q, mine) => `- ${d}, ${mine ? "from me" : "from you"}: “${q}”`,
    wants: "Could you please",
    differs: (a, b) => `tell me which is right, what I was told ${a} or ${b}, and why it changed;`,
    times: (days) => `I asked the following ${days.length} times (${days.map((d) => d.replace(/^on /, "")).join(", ")}) and have had no answer yet.`,
    person: "pass this mail to somebody who can answer it;",
    when: "tell me by which day I will have the answer;",
    cannot: "if it cannot be answered, tell me why.",
    promise: (d) => `tell me what became of what you promised ${d}, and if it is not done, on which day it will be;`,
    goes_on: (d) => `check that what was said ${d} has been carried out, and put it right if it has not;`,
    answer: (n) => (n > 1 ? "answer each of the questions above;" : "answer the question above;"),
    confirm: "confirm the result by replying to this mail.",
    end: "I have all of these mails and can send them again if that helps. Please keep this case open until it is settled. Thank you.",
    bye: (o) => `Kind regards,\n${o}`,
    day: (d) => `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}`,
    today: "in your latest mail",
  },
  zh: {
    hello: (n) => (n ? `${n}，您好：` : "您好："),
    about: (n) => `关于 ${n}，`,
    why: "前后收到的说明不一致，我按邮件原文整理如下。",
    whyOpen: "有些问题我问过几次，一直没有得到答复，在这里一并整理出来。",
    told: "我收到的说明",
    asked: "还没有得到答复的问题",
    line: (d, q, mine) => `- ${d}，${mine ? "我写的" : "收到的说明"}：“${q}”`,
    wants: "想请您",
    differs: (a, b) => `告诉我${a}和${b}的说明哪一个是对的，为什么会改变；`,
    times: (days) => `下面的问题我在${days.join("、")}一共问了${days.length}次，还没有得到答复。`,
    person: "请把这封邮件转给能够答复的负责人；",
    when: "请告诉我哪一天可以得到答复；",
    cannot: "如果无法答复，也请说明原因。",
    promise: (d) => `告诉我${d}答应的事现在怎么样了，如果还没有办好，哪一天可以办好；`,
    goes_on: (d) => `确认${d}所说的是否已经办理，如果没有，请更正；`,
    answer: (n) => (n > 1 ? "逐一答复上面的问题；" : "答复上面的问题；"),
    confirm: "把结果直接回复在这封邮件里。",
    end: "以上邮件我都保留着，需要的话可以再发给您。事情办完之前，请先不要关闭这个工单。谢谢！",
    bye: (o) => o,
    day: (d) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`,
    today: "这次来信",
  },
};

/** Traditional characters for a desk that writes them; quotes stay as they were. */
const inTheirScript = (text, { mail, lang, owner }) => (lang === "zh" && writesTraditional(mail.body) ? inTraditional(text, [owner]) : text);
const headOf = (lang) => (x) => `${x}${lang === "zh" ? "：" : ":"}`;
/** Whom it greets and which number it names: only what stands in the mails. */
function named(reading, { mail, mails }) {
  const number = flat(reading.number);
  const to = flat(reading.to);
  return {
    known: number && [...mails.filter((m) => m.dir !== "other").map((m) => m.text), `${mail.subject} ${mail.body}`].some((x) => holds(x, number)) ? number : "",
    to: to && !/@/.test(to) && holds(`${mail.from} ${mail.body}`, to) ? to : "",
  };
}

/**
 * Asked three times or more without an answer: the days counted, each question in its last wording, and
 * what would end it. `questions` are those that both readings of the mail found open.
 */
export function stillUnanswered({ questions, to, number }, { mail, mails, lang, owner }) {
  const t = TEXT[lang] ?? TEXT.en;
  const open = stillOpen(questions ?? [], { mails }).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const days = [...new Set(mailsThatAsk(mails, questions ?? []).map((m) => t.day(new Date(`${m.at.slice(0, 10)}T00:00:00Z`))))];
  if (!open.length || days.length < 3) return { why: ["it was not asked three times"], text: null };
  const head = headOf(lang);
  const who = named({ to, number }, { mail, mails });
  const text = [
    t.hello(who.to),
    `${who.known ? t.about(who.known) : ""}${t.times(days)}`,
    open.map((q) => `- ${t.day(new Date(`${q.at.slice(0, 10)}T00:00:00Z`))}${lang === "zh" ? "：" : ": "}“${q.quote}”`).join("\n"),
    [head(t.wants), ...[t.answer(open.length), t.person, t.when, t.cannot].map((w, i) => `${i + 1}. ${w}`)].join("\n"),
    t.end,
    owner ? t.bye(owner) : "",
  ].filter(Boolean).join("\n\n");
  return { why: [], text: inTheirScript(text, { mail, lang, owner }) };
}

/** The letter, or the reasons why there is none. `reading`: { to, number, points: [{ kind, then: {mail, words}, now: {mail, words} | null }], questions }. */
export function letter(reading, { mail, mails, now, lang, owner }) {
  const t = TEXT[lang] ?? TEXT.en;
  const why = [];
  const find = (x) => (x?.mail === "new" ? { id: "new", at: now.slice(0, 10), dir: "in", text: mail.body } : mails.find((m) => m.id === x?.mail));
  const shown = (x) => {
    const m = find(x);
    return m && flat(x.words).length >= 4 && holds(m.text, x.words) ? { ...m, quote: quoted(m.text, x.words, owner) } : null;
  };
  const day = (m) => (m.id === "new" ? t.today : t.day(new Date(`${m.at}T00:00:00Z`)));
  const points = [];
  for (const p of (reading?.points ?? []).slice(0, MOST_POINTS)) {
    const then = shown(p.then);
    const today = p.now ? shown(p.now) : null;
    if (!POINTS.includes(p.kind) || !then) { why.push("a statement is not in the mails"); continue; }
    if (p.kind !== "promise" && !today) { why.push("one side of it is not in the mails"); continue; }
    // Both in one mail, or the same words twice, is no contradiction that can be shown.
    if (today && (today.id === then.id || flat(today.quote) === flat(then.quote))) { why.push("both sides are the same"); continue; }
    if (p.kind === "differs" && (then.dir === "out" || today.dir === "out")) { why.push("only what they said can contradict itself"); continue; }
    if (p.kind === "goes_on" && !SETTLED_RE.test(then.quote)) { why.push("nothing was settled there"); continue; }
    if (today && p.kind === "differs" && saysTheSame(then.quote, today.quote)) continue;
    if (p.kind === "promise" && !(p.by && p.by < now.slice(0, 10) && then.dir === "in")) { why.push("the promised day is not over"); continue; }
    points.push({ ...p, then, now: today });
  }
  // "If anything is hard to read, just ask me" is no question of theirs to answer.
  const open = stillOpen(reading?.questions ?? [], { mails }).filter((q) => ASKS_RE.test(q.quote) || /주세요|부탁|please|请|請|麻烦|麻煩/i.test(q.quote));
  // One doubtful point makes the whole letter doubtful, unless two that fit stand beside it.
  if (why.length && points.filter((p) => p.kind !== "promise").length < 2) return { why, text: null };
  if (!points.length && !open.length) return { why: ["there is nothing to set out"], text: null };

  const quotes = new Map();
  for (const p of points) for (const x of [p.then, p.now]) if (x) quotes.set(`${x.id}|${x.quote}`, x);
  const order = (x) => (x.id === "new" ? mails.length : mails.findIndex((m) => m.id === x.id));
  const told = [...quotes.values()].sort((a, b) => order(a) - order(b));
  const wants = [...new Set(points.map((p) => (p.kind === "differs" ? t.differs(day(p.then), day(p.now)) : t[p.kind](day(p.then)))))];
  if (open.length) wants.push(t.answer(open.length));
  wants.push(t.confirm);
  const head = headOf(lang);
  const { to, known } = named(reading, { mail, mails });
  const text = [
    t.hello(to),
    `${known ? t.about(known) : ""}${points.length ? t.why : t.whyOpen}`,
    told.length ? [head(t.told), ...told.map((x) => t.line(day(x), x.quote, x.dir === "out"))].join("\n") : "",
    open.length ? [head(t.asked), ...open.map((q) => t.line(t.day(new Date(`${q.at}T00:00:00Z`)), q.quote, true))].join("\n") : "",
    [head(t.wants), ...wants.map((w, i) => `${i + 1}. ${w}`)].join("\n"),
    t.end,
    owner ? t.bye(owner) : "",
  ].filter(Boolean).join("\n\n");
  return { why: [], text: inTheirScript(text, { mail, lang, owner }) };
}
