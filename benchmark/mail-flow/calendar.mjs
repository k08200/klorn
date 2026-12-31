/**
 * Free times and appointments, worked out by code. The model reads only what the other side
 * asks for; it never sees the calendar. What leaves is about three free times, or a yes to an
 * appointment that the other side has named itself. Never what fills the calendar.
 *
 * calendar: {
 *   zone: "Asia/Seoul",
 *   hours: { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" },   // when the owner meets people
 *   daysOff: ["2027-05-05"],
 *   events: [{ id, title, start: "2027-05-07T15:00", end: "2027-05-07T16:00", allDay?, place?,
 *              with?: ["a@b.example"], status?: "confirmed" | "tentative" | "cancelled" }]
 *   offered: [{ start, end, to: "a@b.example", at: "2027-05-03T10:00:00+09:00" }]   // sent, not answered yet
 * }  Times without an offset are in `zone`; with one they are absolute.
 */
const MIN = 60_000;
const DAY = 1440 * MIN;
export const HOURS = { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" };
/** Nothing sooner than this, so that the owner can still say no. */
const LEAD = 24 * 60 * MIN;
/** Room before and after what is in the calendar. */
const GAP = 30 * MIN;
const FARTHEST = 60 * DAY;
/** A time that was offered is kept for that person this long; nobody else is offered it. */
export const KEPT = 3 * DAY;

/** Making one takes long, so there is one for each zone. */
const formats = new Map();
function partsIn(ms, zone) {
  if (!formats.has(zone))
    formats.set(zone, new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  return Object.fromEntries(formats.get(zone).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}
export const dateIn = (ms, zone) => {
  const p = partsIn(ms, zone);
  return `${p.year}-${p.month}-${p.day}`;
};
export const clockIn = (ms, zone) => {
  const p = partsIn(ms, zone);
  return `${p.hour}:${p.minute}`;
};
export function isZone(zone) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return Boolean(zone);
  } catch {
    return false;
  }
}
/** "Toronto" and "America/Toronto" are one zone. */
export function zoneNamed(x) {
  const name = String(x ?? "").trim().replace(/ /g, "_");
  if (!name || isZone(name)) return name || null;
  return Intl.supportedValuesOf("timeZone").find((z) => z.toLowerCase().endsWith(`/${name.toLowerCase()}`)) ?? null;
}

/** "2027-05-07T15:00" on the clocks of `zone`. NaN for a time that the clocks skip. */
export function toMs(local, zone) {
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(local)) return Date.parse(local);
  const want = local.length === 10 ? `${local}T00:00` : local.slice(0, 16);
  const guess = Date.parse(`${want}Z`);
  if (Number.isNaN(guess)) return Number.NaN;
  for (const h of [0, -1, 1]) {
    const seen = (ms) => Date.parse(`${dateIn(ms, zone)}T${clockIn(ms, zone)}Z`) - ms;
    const ms = guess - seen(guess - seen(guess) + h * 60 * MIN);
    if (`${dateIn(ms, zone)}T${clockIn(ms, zone)}` === want) return ms;
  }
  return Number.NaN;
}
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const weekdayOf = (date) => new Date(`${date}T00:00Z`).getUTCDay();

/** What fills the calendar, as spans. A tentative entry counts; a cancelled one does not. */
function busyIn({ events = [], zone }) {
  return events
    .filter((e) => e.status !== "cancelled")
    .map((e) => {
      const from = toMs(e.allDay ? e.start.slice(0, 10) : e.start, zone);
      // The end of an all-day entry is its last day.
      const to = e.allDay ? toMs(addDays((e.end ?? e.start).slice(0, 10), 1), zone) : toMs(e.end ?? e.start, zone);
      return { from, to: Math.max(to, from + 1), event: e };
    });
}

/** Hours of the day by what they asked for. */
const PART = { morning: ["00:00", "12:00"], afternoon: ["12:00", "18:00"], evening: ["18:00", "22:00"], any: ["00:00", "24:00"] };

/**
 * Free times to choose from, as spans; [] when fewer than two are free. They lie on different
 * days where that is possible, and in turn before and after noon, so that one of them suits.
 */
export function freeTimes(calendar, { now, from, to, minutes = 60, part = "any", zone: theirs, count = 3, address = "", not = [], early, latest, clocks, evenings = false, all = false, every = false }) {
  const { zone, hours = HOURS, daysOff = [] } = calendar;
  const start = Date.parse(now) + LEAD;
  const first = from ?? dateIn(start, zone);
  const last = to ?? addDays(first, 13);
  if (Date.parse(last) < Date.parse(first) || Date.parse(last) - Date.parse(now) > FARTHEST || !(minutes >= 10 && minutes <= 240)) return [];
  const busy = busyIn(calendar);
  for (const o of calendar.offered ?? []) {
    const age = Date.parse(now) - Date.parse(o.at);
    if (o.to.toLowerCase() !== address.toLowerCase() && age < KEPT) busy.push({ from: toMs(o.start, zone) + GAP, to: toMs(o.end, zone) - GAP, event: null });
  }
  if (busy.some((b) => Number.isNaN(b.from) || Number.isNaN(b.to))) return [];
  const [low, high] = PART[part] ?? PART.any;
  const days = [];
  for (let d = first; d <= last; d = addDays(d, 1)) {
    if (!hours.days.includes(weekdayOf(d)) || daysOff.includes(d) || not.includes(d)) continue;
    const slots = [];
    for (let m = 0; m < 1440; m += 30) {
      const clock = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      if (clock < hours.from || clock >= hours.to || clock < low || clock >= high) continue;
      const s = toMs(`${d}T${clock}`, zone);
      const e = s + minutes * MIN;
      if (Number.isNaN(s) || s < start || dateIn(e - 1, zone) !== d) continue;
      const endClock = clockIn(e, zone) === "00:00" ? "24:00" : clockIn(e, zone);
      if (endClock > hours.to) continue;
      // Lunch.
      if (clock < "13:00" && endClock > "12:00") continue;
      if (busy.some((b) => s < b.to + GAP && e > b.from - GAP)) continue;
      // Within the hours that suit them, on the clocks they named them by.
      const own = clocks ?? theirs ?? zone;
      if ((early && clockIn(s, own) < early) || (latest && (clockIn(e, own) > latest || dateIn(e, own) !== dateIn(s, own)))) continue;
      // Not in their night; until eleven when they name an hour of their evening themselves.
      if (theirs && (clockIn(s, theirs) < "08:00" || clockIn(e, theirs) > (evenings ? "23:00" : "20:00") || dateIn(s, theirs) !== dateIn(e, theirs))) continue;
      slots.push({ start: s, end: e, early: clock < "12:00", whole: m % 60 === 0 });
    }
    if (slots.length) days.push(slots);
  }
  if (every) return days.flat().map(({ start: x, end: y }) => ({ start: x, end: y }));
  if (all) {
    // Everything to choose from, some of each day: full hours first.
    const each = Math.max(3, Math.floor(30 / (days.length || 1)));
    // Spread over the whole day: somebody may have time only at its end.
    const spread = (s) => (s.length <= each ? s : Array.from({ length: each }, (_, i) => s[Math.round((i * (s.length - 1)) / (each - 1))]));
    const some = (s) => (s.filter((x) => x.whole).length >= each ? s.filter((x) => x.whole) : s);
    return days.flatMap((s) => [...new Set(spread(some(s)))]).slice(0, 42).map(({ start: x, end: y }) => ({ start: x, end: y }));
  }
  return choose(days, count);
}

/** Two or three of these, on different days and parts of the day where that can be. */
export function pickTimes(spans, zone, count = 3) {
  const days = new Map();
  for (const x of spans) {
    const d = dateIn(x.start, zone);
    const clock = clockIn(x.start, zone);
    days.set(d, [...(days.get(d) ?? []), { ...x, early: clock < "12:00", whole: clock.endsWith(":00") }]);
  }
  return choose([...days.values()], count);
}
function choose(days, count) {
  const best = (slots, early) => slots.find((s) => s.early === early && s.whole) ?? slots.find((s) => s.early === early) ?? slots.find((s) => s.whole) ?? slots[0];
  const out = [];
  if (days.length >= count) {
    for (let i = 0; i < count; i++) out.push(best(days[Math.round((i * (days.length - 1)) / (count - 1 || 1))], i % 2 === 0));
  } else {
    for (const early of [true, false]) for (const slots of days) {
      const s = best(slots, early);
      if (out.length < count && !out.some((o) => s.start < o.end + GAP && s.end > o.start - GAP)) out.push(s);
    }
    for (const s of days.flat()) if (out.length < count && !out.some((o) => s.start < o.end + GAP && s.end > o.start - GAP)) out.push(s);
    // Only one of them will be taken, so two may touch when there is no other way.
    if (out.length < 2) for (const s of days.flat()) if (out.length < 2 && !out.some((o) => s.start < o.end && s.end > o.start)) out.push(s);
  }
  const spans = out.sort((a, b) => a.start - b.start).map(({ start: a, end: b }) => ({ start: a, end: b }));
  return spans.length >= 2 ? spans : [];
}

const plain = (s) => String(s ?? "").toLowerCase().replace(/[\s.,'"“”‘’()（）-]/g, "");

/** "Yours", "the", "앞에서", "您那边": words that point at a place without naming it. */
const POINTS_RE = /\b(?:the|a|at|in|on|ours?|your?s?|my|mine|here|there|place|house|home)\b|(?<![가-힣])(?:우리|저희|그|이|거기|여기)(?![가-힣])|(?:에서|으로|에|로)(?=\s|$)|您|你|我|们|們|这里|那里|这边|那边|店里|家里|馆里|館裡|所里|所裡|厂里|廠裡|的|在/gi;
const OWN_PLACE_RE = /^\s*(?:(?:저희|우리) ?(?:사무실|회사|센터|가게|병원|매장|공방|작업실|연구실)|our (?:office|place|shop|studio|clinic|premises)|(?:我们|我們|我)(?:的)?(?:公司|办公室|辦公室|店里|店裡|工作室|诊所|診所|事务所|事務所)|[本敝](?:所|店|公司|院|馆|館|校))\s*(?:에서|로|으로)?\s*$/i;
const ROOM_RE = /^(?:상담실|회의실|사무실|진료실|응접실|미팅룸|office|room|meeting|conference|studio|会议室|會議室|办公室|辦公室|接待室)$/i;
/** "Our shop", "the house", "저희 집": a place without a name. What is left is a floor or a room, or nothing. */
export const placeNamed = (said) =>
  String(said ?? "")
    .replace(/지하 ?(\d) ?층/g, "B$1")
    .replace(/(?<![가-힣])(?:우리|저희)(?: ?(?:집|댁|가게|매장|사무실|회사|공방|작업실))?(?![가-힣])|\b(?:the|at|our|my|your|here) (?:house|home|place|shop|store|office)\b|(?:我们|我們|我)(?:的)?(?:家|店|公司)(?:里|裡)?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
/** Every word that names the place stands in the entry too; north is not south, the 2nd floor not the 3rd. */
export function samePlace(said, entry) {
  if (!entry) return false;
  const words = said.toLowerCase().replace(POINTS_RE, " ").split(/[\s,.()（），、'’"“”-]+/).filter(Boolean);
  const there = plain(entry);
  // "3층 상담실" is in "맑은샘치과 3층": the kind of room may go unsaid once the rest fits.
  const found = words.filter((w) => there.includes(plain(w)));
  // "民宿茶室" for "民宿一楼茶室": nothing in it that the entry does not have, in the same order.
  const [one] = words;
  if (words.length === 1 && /^[\u4e00-\u9fff\d]{4,}$/.test(one)) {
    let at = 0;
    for (const c of there) if (c === one[at]) at++;
    if (at === one.length) return true;
  }
  return found.length > 0 && words.every((w) => found.includes(w) || (ROOM_RE.test(w) && found.some((x) => !ROOM_RE.test(x))));
}

/** The entry names their address or firm; without addresses, its title names them. */
function withThem(event, address, names) {
  const domain = (a) => a.toLowerCase().split("@")[1];
  const people = (event.with ?? []).map((a) => a.toLowerCase());
  if (people.length) return people.some((a) => a === address.toLowerCase() || (domain(a) === domain(address) && !SHARED_RE.test(domain(a))));
  return names.some((n) => plain(n).length >= 2 && plain(event.title).includes(plain(n)));
}

/**
 * Does the appointment stand that they name? `ok` only when one entry begins at that very time,
 * is with them, is firm, names no other place, and nothing else lies over it. Else `why`.
 */
export function appointment(calendar, { now, day, at, place, zone, address, names = [] }) {
  const ms = toMs(`${day}T${at}`, zone ?? calendar.zone);
  if (Number.isNaN(ms)) return { ok: false, why: "no clear time" };
  if (ms <= Date.parse(now)) return { ok: false, why: "that time is over" };
  const busy = busyIn(calendar);
  const same = busy.filter((b) => b.from === ms && !b.event.allDay);
  if (!same.length) return { ok: false, why: "nothing begins in the calendar at that time" };
  const theirs = same.filter(({ event }) => withThem(event, address, names));
  if (theirs.length !== 1) return { ok: false, why: "the entry in the calendar is not with them" };
  const [found] = theirs;
  if (found.event.status === "tentative") return { ok: false, why: "the entry is not firm yet" };
  // "Our office" is theirs, and the entry names it by the name that stands in its title.
  // "本所12楼": theirs, and the floor is held against the entry.
  place = (place ?? "").replace(/^\s*[本敝](?:所|店|公司|院|馆|館|校)(?=.)/, "") || null;
  const own = OWN_PLACE_RE.test(place ?? "") && found.event.title.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => w.length >= 3 && plain(found.event.place ?? "").includes(w));
  if (place && !own && !samePlace(place, found.event.place)) return { ok: false, why: "the place is not the one in the calendar" };
  if (busy.some((b) => b !== found && b.from < found.to && b.to > found.from)) return { ok: false, why: "something else lies over it" };
  return { ok: true, event: found.event };
}

/** What the calendar has with them, nearest to the day they name: for the owner's eyes, never for the reply. */
export function entriesWith(calendar, { now, day, address, names = [] }) {
  const near = toMs(`${day}T12:00`, calendar.zone);
  return (calendar.events ?? [])
    .filter((e) => withThem(e, address, names))
    .map((event) => ({ event, ms: toMs(event.allDay ? event.start.slice(0, 10) : event.start, calendar.zone) }))
    .filter((x) => x.ms > Date.parse(now) && Math.abs(x.ms - near) <= 14 * DAY)
    .sort((x, y) => Math.abs(x.ms - near) - Math.abs(y.ms - near))
    .map((x) => x.event);
}
const SHARED_RE = /^(?:gmail|googlemail|naver|daum|hanmail|kakao|nate|outlook|hotmail|live|yahoo|icloud|me|proton|protonmail|qq|163|126|foxmail)\./;

const WEEKDAYS = [
  [/일요일|\bsun(?:days?)?\b|(?:星期|周|週|礼拜|禮拜)[日天]/i, 0], [/월요일|\bmon(?:days?)?\b|(?:星期|周|週|礼拜|禮拜)一/i, 1], [/화요일|\btue(?:s|sdays?)?\b|(?:星期|周|週|礼拜|禮拜)二/i, 2],
  [/수요일|\bwed(?:s|nesdays?)?\b|(?:星期|周|週|礼拜|禮拜)三/i, 3], [/목요일|\bthu(?:rs?|rsdays?)?\b|(?:星期|周|週|礼拜|禮拜)四/i, 4], [/금요일|\bfri(?:days?)?\b|(?:星期|周|週|礼拜|禮拜)五/i, 5], [/토요일|\bsat(?:urdays?)?\b|(?:星期|周|週|礼拜|禮拜)六/i, 6],
];
export const weekdaysNamed = (text) => WEEKDAYS.filter(([re]) => re.test(text)).map(([, n]) => n);

/** The day that words such as "tomorrow" or "next week" mean, as [first, last]; null for none of them. */
export function daysMeant(text, today) {
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const t = text.replace(/\bday after tomorrow\b/gi, "모레").replace(/大后天|大後天/g, "글피");
  const near = [[/내일|(?<![가-힣])낼(?![가-힣])|\b(?:tomorrow|tmrw?|tomoz)\b|明天|明儿|明兒|聽日|听日/i, 1], [/모레|后天|後天|後日/, 2], [/글피/, 3]].filter(([re]) => re.test(t)).map(([, n]) => n);
  if (near.length) return [addDays(today, near[0]), addDays(today, near.at(-1))];
  if (/다다음 ?주|\bweek after next\b|下下(?:周|週|星期)/i.test(text)) return [addDays(monday, 14), addDays(monday, 20)];
  if (/다음 ?주|\bnext week\b|下(?:周|週|星期|礼拜|禮拜)/i.test(text)) return [addDays(monday, 7), addDays(monday, 13)];
  if (/이번 ?주|금주|\bthis week\b|这(?:周|星期)|這(?:週|周|星期)|本周|本週/i.test(text)) return [today, addDays(monday, 6)];
  return null;
}
