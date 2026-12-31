/**
 * When each side can and cannot, for free times that are offered. The third reading only says what a
 * sentence means ("I leave at five" is: not after 17:00, on their clock). Every sum is done here: in
 * sets 34 and 35 the model found the sentences and then named the wrong ones of 25 numbered times.
 */
import { clockIn, dateIn, freeTimes, pickTimes, weekdayOf, weekdaysNamed, zoneNamed } from "./calendar.mjs";
import { clockWords, hourSaid, limitsAnHour } from "./reply-plan.mjs";

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const bare = (s) => flat(s).toLowerCase().replace(/[\s.,!?~'"“”‘’。，！？、:：()（）-]/g, "");
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const HOUR = /^(?:[01]\d|2[0-4]):[0-5]\d$/;

/** Words for a part of the day, and the hours that such words can mean. */
const PARTS = [
  [/오전|아침|새벽|\bmornings?\b|上午|早上|早晨|清晨/i, ["00:00", "12:00"]],
  [/오후|\bafternoons?\b|下午/i, ["12:00", "18:00", "24:00"]],
  [/저녁|밤|\bevenings?\b|\bnights?\b|晚上|傍晚/i, ["18:00", "24:00"]],
  [/(?:업무|근무|일과) ?시간|\b(?:office|working|business) hours\b|上班时间|上班時間|工作时间|工作時間|营业时间|營業時間/i, ["08:00", "08:30", "09:00", "09:30", "10:00", "17:00", "17:30", "18:00", "18:30", "19:00"]],
  [/점심|\blunch(?:time)?\b|午休|中午|午饭|午飯/i, ["12:00", "13:00", "14:00"]],
];
/** A weekday on which somebody is always away: "Wednesdays I'm on the van", "수요일마다", "每周二". */
const EVERY_WEEK_RE = /요일(?:마다|에는|엔|은|이나|하고|과)|매주|\b(?:mon|tues|wednes|thurs|fri|satur|sun)days\b|\b(?:every|each) (?:mon|tues|wednes|thurs|fri|satur|sun)day|\bnever do\b|(?:每|每个|每個)(?:周|週|星期|礼拜|禮拜)|(?:周|週|星期|礼拜|禮拜)[一二三四五六日天](?:、[一二三四五六日天]|和[^，。]{1,3})?(?:都|全天|休息|公休|固定)/i;
/** "I leave at five", "9시에 출근", "五点下班": an hour that begins or ends a day, without "from" or "until". */
const DAY_ENDS_RE = /\b(?:leav\w*|out the door|off the line|gone|stop\w*|clos\w*|shut\w*|start\w*|begin\w*|open\w*|finish\w*|end\w*|done|pick\w*|collect\w*|fetch\w*|desk|get in|come in|back|teach\w*|lunch|bed)\b|퇴근|출근|끝|시작|닫|엽니|열어|등원|하원|데리러|점심|자러|잡니다|下班|上班|关门|關門|开门|開門|打烊|接(?:孩子|小孩|儿子|女儿)|午休|上课|上課|下课|下課|睡/i;
const limitsTheDay = (s) => limitsAnHour(s) || (/\d{1,2}:\d{2}/.test(clockWords(s)) && DAY_ENDS_RE.test(s) && !/\b(?:yesterday|last (?:week|month|time))\b|어제|지난|昨天|上次/i.test(s));

/** Longer than half an hour, forty to fifty minutes: the longest that the words allow. */
const LENGTHS = [
  [/(\d{1,3}) ?(?:~|-|–|to|or|에서|到|至) ?(\d{1,3}) ?(?:분|min|分)/i, (m) => Number(m[2])],
  [/이삼십 ?분|二三十分|两三十分/, () => 30],
  [/삼사십 ?분|三四十分/, () => 40],
  [/사오십 ?분|四五十分/, () => 50],
  [/半个?多(?:钟头|小时)|半個?多(?:鐘頭|小時)|(?:a bit|a little|slightly) (?:more|longer) than half an hour|30분 ?(?:조금 )?(?:넘게|이상)/i, () => 45],
  [/一个?半(?:钟头|小时)|一個?半(?:鐘頭|小時)|한 ?시간 ?반|\ban hour and a half\b|\bhour and a half\b/i, () => 90],
  [/一个?多(?:钟头|小时)|一個?多(?:鐘頭|小時)|한 ?시간 ?(?:조금 )?(?:넘게|이상)|(?:a bit|a little|just) over an hour/i, () => 90],
];

const nextDay = (day, n) => (day ? new Date(Date.parse(`${day}T00:00Z`) + n * 864e5).toISOString().slice(0, 10) : null);
const ASKS_WHEN_RE = /언제|몇 ?시|\bwhen\b|\bwhat time\b|什么时候|什麼時候|哪天|何时|何時|几点|幾點/i;
const CANNOT_RE = /안 ?(?:되|돼|됩|된)|못|어렵|어려|힘들|빼|제외|피해|말고|외근|휴무|쉬|출장|없|\b(?:not|no|never|except|but|away|off|out|busy|can't|cannot|won't|unavailable|hopeless)\b|n't\b|不|没|沒|除|别|別|休|出差|外出|忙/i;
const LAST_DAY_RE = /전에|전까지|마감|\b(?:before|deadline|due|by)\b|之前|以前|前|死线|死線|截止/i;

const sentencesOf = (text) => String(text ?? "").replace(/([ap])\.\s?m\./gi, "$1m").split(/(?<=[。！？])\s*|(?<=[.!?~])\s+|\n+/).map(flat).filter(Boolean);

const SPOKEN = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
const NUMBER_RE = /\d{1,2}|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|열한|열두|다섯|여섯|일곱|여덟|아홉|열|한|두|세|네|十[一二]?|[一二两兩三四五六七八九]/gi;
/**
 * Do the words allow this hour: said as an hour, on either half of the clock ("ten till three"), or
 * as a part of the day. Nobody begins to receive calls between midnight and six.
 */
const allows = (words, hour) => {
  if (hour === "00:00" || hour === "24:00" || hourSaid(words, hour)) return true;
  if (PARTS.some(([re, hours]) => re.test(words) && hours.includes(hour))) return true;
  const [h, min] = hour.split(":").map(Number);
  const said = (words.match(NUMBER_RE) ?? []).map((x) => SPOKEN[x.toLowerCase()] ?? Number(x));
  return h >= 6 && (said.includes(h) || said.includes(h % 12 || 12)) && (min === 0 || (clockWords(words).match(/:(\d{2})/g) ?? []).includes(`:${String(min).padStart(2, "0")}`));
};

/** Copied in simplified characters, or with a word left out, it is still the same sentence. */
function sameSentence(a, b) {
  const [x, y] = [bare(a), bare(b)].sort((p, q) => p.length - q.length);
  if (!x) return false;
  if (y.includes(x)) return true;
  const pairs = (s) => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));
  const [p, q] = [pairs(x), new Set(pairs(y))];
  return p.length > 6 && p.filter((z) => q.has(z)).length / p.length >= 0.5;
}

/** Hours named in the new mail that limit nobody. Two of them are a choice they put. */
function hoursToChooseFrom(body, limits) {
  const left = sentencesOf(body).filter((s) => !limitsTheDay(s) && !limits.some((x) => sameSentence(x.words, s)));
  // Opening hours under a signature are a span, not two times.
  const SPAN = /\d{1,2}:\d{2} ?(?:-|–|—|~|to|until|till|부터|에서|到|至) ?\d{1,2}:\d{2}/g;
  return left.flatMap((s) => clockWords(s).replace(SPAN, " ").match(/\d{1,2}:\d{2}/g) ?? []).length;
}

/**
 * Reasons why no time is offered; [] when plan.slots holds two or three that suit both.
 * reading: { whose, minutes, zone, limits: [{ mail, words, days, from, until, can, clock }] }
 */
export function keepLimits(plan, reading, { calendar, owner, mail, mails = [] }) {
  if (!reading || !Array.isArray(reading.limits)) return ["the times were not checked"];
  const low = (s) => flat(s).toLowerCase();
  // The owner by name. The one who writes asks for no time of their own: that is a slip of the reading.
  const who = low(reading.whose);
  const signed = who.length > 1 && low(mail?.body).slice(-40).includes(who);
  if (!(who === "owner" || signed || (who.length > 2 && [owner, flat(mail?.from).replace(/<.*/, "")].some((x) => x && low(x).includes(who))))) return ["they ask for the time of somebody else"];

  const theirs = [plan.time?.zone, reading.zone].map(zoneNamed).find((z) => z && z !== calendar.zone) ?? null;
  const limits = reading.limits.filter((x) => x && (x.from || x.until || x.days?.length));
  if (hoursToChooseFrom(mail.body, reading.limits) >= 2) return ["they name the times to choose from"];

  // Every sentence in which code sees such a limit must have been read.
  const talk = [{ text: mail.body, id: "new" }, ...mails.filter((m) => m.dir !== "other")];
  // "The saw stops at six. At eight I put the children to bed. Between those two I am yours": the last one says it all.
  const hoursIn = (t) => (clockWords(t).match(/\d{1,2}:\d{2}/g) ?? []).map((h) => Number(h.split(":")[0]) % 12);
  const read = (s, id) => {
    if (reading.limits.some((x) => sameSentence(x.words, s))) return true;
    const known = limits.filter((x) => x.mail === id).flatMap((x) => [x.from, x.until]).filter(Boolean).map((h) => Number(h.slice(0, 2)) % 12);
    const own = hoursIn(s);
    return own.length > 0 && !weekdaysNamed(s).length && own.every((h) => known.includes(h));
  };
  for (const { text, id } of talk)
    for (const s of sentencesOf(text)) {
      const always = id !== "new" && weekdaysNamed(s).length && EVERY_WEEK_RE.test(s);
      if ((limitsTheDay(s) || always) && !read(s, id)) return ["an hour that limits them is left out"];
    }

  const rules = [];
  for (const x of limits) {
    const words = `${flat(x.words)} ${sentencesOf(talk.find((m) => m.id === x.mail)?.text).find((s) => sameSentence(s, x.words)) ?? ""}`;
    const [from, until] = [x.from ?? "00:00", x.until ?? "24:00"];
    // "Before that I cannot": the hour stands in the sentence before it.
    const around = talk.map((m) => m.text).join("\n");
    if (![from, until].every((h) => HOUR.test(h) && (allows(words, h) || sentencesOf(around).some((s) => limitsTheDay(s) && allows(s, h)))) || from >= until) return ["the hour that suits them is not clear"];
    const days = (x.days ?? []).map((d) => low(d).slice(0, /^\d/.test(d) ? 10 : 3));
    if (days.some((d) => !DAYS.includes(d) && !/^\d{4}-\d{2}-\d{2}$/.test(d))) return ["the days are not clear"];
    // "Thursday and Friday I am in town, when may I come?" is no day on which they cannot.
    const asked = (d) => plan.wanted.from && d >= plan.wanted.from && d <= (plan.wanted.to ?? plan.wanted.from);
    const within = days.some((d) => (/^\d/.test(d) ? asked(d) : [0, 1, 2, 3, 4, 5, 6].map((n) => nextDay(plan.wanted.from, n)).some((y) => y && asked(y) && DAYS[weekdayOf(y)] === d)));
    if (x.can === false && within && x.mail === "new" && ASKS_WHEN_RE.test(x.words) && !CANNOT_RE.test(x.words)) return ["the days are not clear"];
    const only = days.length === 1 && /^\d/.test(days[0]) && LAST_DAY_RE.test(words);
    rules.push({ from: only && x.can === false ? "00:00" : from, until, days, last: only, can: x.can !== false, zone: x.clock === "theirs" && theirs ? theirs : calendar.zone });
  }
  const onDay = (r, date) => !r.days.length || r.days.includes(date) || r.days.includes(DAYS[weekdayOf(date)]);
  const at = (slot, zone) => {
    const [date, start, end] = [dateIn(slot.start, zone), clockIn(slot.start, zone), clockIn(slot.end, zone)];
    return { date, start, end: dateIn(slot.end, zone) !== date ? (end === "00:00" ? "24:00" : "99:99") : end };
  };
  const inside = (r, slot) => {
    const x = at(slot, r.zone);
    return x.start >= r.from && x.end <= r.until;
  };
  const only = rules.filter((r) => r.can && r.days.length);
  const last = rules.filter((r) => !r.can && r.last);
  const suits = (slot) =>
    rules.every((r) => {
      const x = at(slot, r.zone);
      if (r.can) return r.days.length > 0 || inside(r, slot);
      return !onDay(r, x.date) || x.end <= r.from || x.start >= r.until;
    }) &&
    // "Thursday or Friday" and "mornings": the day must be one that suits them, and where a sentence
    // names hours for that day ("Monday from two, Tuesday until noon") one of these must fit as well.
    (!only.length || only.some((r) => onDay(r, at(slot, r.zone).date))) &&
    ((theDays) => !theDays.length || theDays.some((r) => inside(r, slot)))(only.filter((r) => (r.from !== "00:00" || r.until !== "24:00") && onDay(r, at(slot, r.zone).date))) &&
    // "It must be done before Monday the 30th": that day and everything after it.
    last.every((r) => `${at(slot, r.zone).date}T${at(slot, r.zone).end}` <= `${r.days[0]}T${r.from}`);

  const said = [mail.body, ...talk.slice(1).map((m) => m.text)].flatMap((t) => LENGTHS.map(([re, n]) => { const m = re.exec(t); return m ? n(m) : 0; }));
  const minutes = Math.max(plan.wanted.minutes, Number(reading.minutes) || 0, ...said);
  const named = rules.some((r) => r.can && r.zone === theirs && r.until > "20:00");
  const free = freeTimes(calendar, { ...plan.wanted, minutes, zone: theirs ?? undefined, evenings: named, every: true });
  plan.time.zone = theirs;
  plan.slots = pickTimes(free.filter(suits), calendar.zone);
  return plan.slots.length ? [] : ["not enough free times that fit what they and the owner have written"];
}
