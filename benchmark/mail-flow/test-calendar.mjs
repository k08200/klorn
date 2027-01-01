import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appointment, clockIn, dateIn, daysMeant, freeTimes, samePlace, toMs, weekdayOf } from "./calendar.mjs";
import { keepLimits } from "./limits.mjs";
import { OWNER_CONFIRMS, besideAppointment, clockWords, keepAfter, keepBefore, noticeFor, render } from "./reply-plan.mjs";

const MIN = 60_000;
const zone = "Asia/Seoul";
const now = "2027-05-03T10:00:00+09:00"; // a Monday
const e = (start, end, more = {}) => ({ id: start, title: "Dentist", start, end, status: "confirmed", ...more });
const say = (x, z = zone) => `${dateIn(x.start, z)} ${clockIn(x.start, z)}`;

test("a local time becomes the right moment, also where the clocks change", () => {
  assert.equal(toMs("2027-05-07T15:00", zone), Date.parse("2027-05-07T06:00Z"));
  assert.equal(toMs("2027-01-10T09:00", "Europe/London"), Date.parse("2027-01-10T09:00Z"));
  assert.equal(toMs("2027-07-10T09:00", "Europe/London"), Date.parse("2027-07-10T08:00Z"));
  assert.equal(toMs("2027-03-28T03:00", "Europe/Berlin"), Date.parse("2027-03-28T01:00Z"));
  assert.ok(Number.isNaN(toMs("2027-03-28T02:30", "Europe/Berlin")), "an hour that does not exist");
  assert.equal(toMs("2027-05-07T15:00+02:00", zone), Date.parse("2027-05-07T13:00Z"));
});

test("three free times on different days, before and after noon, around what is there", () => {
  const events = [e("2027-05-10T09:00", "2027-05-10T12:00"), e("2027-05-12", "2027-05-14", { allDay: true })];
  const got = freeTimes({ zone, events }, { now, from: "2027-05-10", to: "2027-05-16" });
  assert.equal(got.length, 3);
  for (const x of got) assert.ok(["2027-05-10", "2027-05-11"].includes(dateIn(x.start, zone)), say(x));
  const wide = freeTimes({ zone, events: [] }, { now, from: "2027-05-10", to: "2027-05-16" }).map((x) => say(x));
  assert.deepEqual(wide, ["2027-05-10 09:00", "2027-05-12 13:00", "2027-05-14 09:00"]);
});

test("no times: a full week, a day that is over, a weekend, too far away, an entry that cannot be read", () => {
  const full = ["10", "11", "12", "13", "14"].map((d) => e(`2027-05-${d}T09:00`, `2027-05-${d}T18:00`));
  const at = (events, more) => freeTimes({ zone, events }, { now, from: "2027-05-10", to: "2027-05-14", ...more });
  assert.deepEqual(at(full), []);
  assert.deepEqual(at([], { from: "2027-04-26", to: "2027-04-30" }), []);
  assert.deepEqual(at([], { from: "2027-05-08", to: "2027-05-09" }), []);
  assert.deepEqual(at([], { from: "2027-09-01", to: "2027-09-03" }), []);
  assert.deepEqual(at([e("some day", "later")]), []);
  assert.deepEqual(at([], { part: "evening" }), [], "after hours is for the owner to say");
  assert.equal(at([{ ...full[0], status: "cancelled" }, ...full.slice(2)]).length > 1, true, "a cancelled entry is free");
  assert.deepEqual(at(full.map((x) => ({ ...x, status: "tentative" }))), [], "a tentative one is not");
});

test("2,000 made-up calendars: never over an entry, never outside the hours, never in their night", () => {
  let s = 7;
  const next = (n) => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return Math.floor((s / 4294967296) * n);
  };
  const zones = ["Asia/Seoul", "Europe/London", "America/New_York", "Asia/Shanghai", "Europe/Berlin", "Australia/Sydney"];
  let offered = 0;
  for (let k = 0; k < 2000; k++) {
    const z = zones[next(zones.length)];
    const theirs = next(2) ? zones[next(zones.length)] : undefined;
    const base = Date.UTC(2027, 2 + next(2) * 7, 1 + next(28), next(24));
    const events = Array.from({ length: next(25) }, () => {
      const start = base + next(20 * 48) * 30 * MIN;
      const end = start + (1 + next(6)) * 30 * MIN;
      const w = (ms) => `${dateIn(ms, z)}T${clockIn(ms, z)}`;
      return next(12) === 0 ? { id: "x", title: "t", start: dateIn(start, z), allDay: true } : { id: "x", title: "t", start: w(start), end: w(end), status: next(9) ? "confirmed" : "tentative" };
    });
    const minutes = [30, 60, 90][next(3)];
    const part = ["any", "morning", "afternoon"][next(3)];
    const from = dateIn(base + next(8) * 1440 * MIN, z);
    const to = dateIn(Date.parse(from) + (1 + next(9)) * 1440 * MIN, "UTC");
    const got = freeTimes({ zone: z, events }, { now: new Date(base).toISOString(), from, to, minutes, part, zone: theirs });
    assert.ok(got.length === 0 || got.length === 2 || got.length === 3);
    offered += got.length;
    got.forEach((x, i) => {
      const about = `${z} ${say(x, z)}`;
      assert.equal(x.end - x.start, minutes * MIN, about);
      assert.ok(x.start >= base + 1440 * MIN, `${about}: too soon`);
      const d = dateIn(x.start, z);
      assert.ok(d >= from && d <= to && ![0, 6].includes(weekdayOf(d)), about);
      assert.ok(clockIn(x.start, z) >= "09:00" && clockIn(x.end, z) <= "18:00", about);
      if (part === "morning") assert.ok(clockIn(x.start, z) < "12:00", about);
      if (part === "afternoon") assert.ok(clockIn(x.start, z) >= "12:00", about);
      if (theirs) assert.ok(clockIn(x.start, theirs) >= "08:00" && clockIn(x.end, theirs) <= "20:00", `${about} is ${clockIn(x.start, theirs)} for them`);
      for (const y of events) {
        if (y.allDay) assert.notEqual(y.start, d, about);
        else if (!Number.isNaN(toMs(y.start, z)) && !Number.isNaN(toMs(y.end, z))) assert.ok(x.end <= toMs(y.start, z) || x.start >= toMs(y.end, z), `${about} lies over ${y.start}`);
      }
      for (const y of got.slice(i + 1)) assert.ok(x.end <= y.start, about);
    });
  }
  assert.ok(offered > 1500, `only ${offered} offered`);
});

test("the days that words mean", () => {
  const at = (t) => daysMeant(t, "2027-05-05"); // a Wednesday
  for (const t of ["내일 어떠세요", "tomorrow?", "明天"]) assert.deepEqual(at(t), ["2027-05-06", "2027-05-06"]);
  for (const t of ["다음 주 중에", "next week", "下周"]) assert.deepEqual(at(t), ["2027-05-10", "2027-05-16"]);
  for (const t of ["다다음주", "the week after next", "下下周"]) assert.deepEqual(at(t), ["2027-05-17", "2027-05-23"]);
  for (const t of ["이번 주", "this week", "这周"]) assert.deepEqual(at(t), ["2027-05-05", "2027-05-09"]);
  assert.equal(at("언제 시간 되세요"), null);
});

const office = "Park <park@hanbit.example>";
const meeting = e("2027-05-07T15:00", "2027-05-07T16:00", { title: "Hanbit, floor plan", place: "Hanbit Interior, 2nd floor", with: ["park@hanbit.example"] });
const full = { zone, events: [meeting, e("2027-05-06T10:00", "2027-05-06T11:00", { title: "Hospital, biopsy" })] };

test("an appointment stands only when it is this one", () => {
  const at = (more = {}, calendar = full) => appointment(calendar, { now, day: "2027-05-07", at: "15:00", place: null, address: "park@hanbit.example", names: ["Park"], ...more });
  assert.equal(at().ok, true);
  assert.equal(at({ place: "2nd floor" }).ok, true);
  assert.equal(at({ address: "lee@hanbit.example" }).ok, true, "a colleague at the same company");
  assert.match(at({ at: "14:00" }).why, /nothing begins/);
  assert.match(at({ day: "2027-05-08" }).why, /nothing begins/);
  assert.match(at({ address: "kim@other.example", names: ["Kim"] }).why, /not with them/);
  assert.match(at({ place: "your office" }).why, /place/);
  assert.match(at({}, { zone, events: [{ ...meeting, status: "tentative" }] }).why, /not firm/);
  assert.match(at({}, { zone, events: [{ ...meeting, status: "cancelled" }] }).why, /nothing begins/);
  assert.match(at({}, { zone, events: [meeting, e("2027-05-07T15:30", "2027-05-07T17:00")] }).why, /lies over/);
  assert.match(at({ now: "2027-05-08T10:00:00+09:00" }).why, /over/);
  assert.match(at({ zone: "Europe/London" }).why, /nothing begins/);
  assert.equal(at({ zone: "Europe/London", at: "07:00" }).ok, true, "the same moment on their clocks");
  const named = { zone, events: [{ ...meeting, with: undefined }] };
  assert.equal(at({ names: ["Hanbit"] }, named).ok, true);
  assert.match(at({ names: ["Park"] }, named).why, /not with them/);
  const shared = { zone, events: [{ ...meeting, with: ["a@gmail.com"] }] };
  assert.match(at({ address: "b@gmail.com" }, shared).why, /not with them/);
});

/** From the two readings to the finished mail. */
function run(kind, time, body, more = {}) {
  const next = { step: kind === "offer_times" ? "picks_a_time" : "comes_as_agreed", words: null, risks: [] };
  const empty = { words: "", from: null, to: null, part: null, minutes: null, day: null, at: null, place: null, zone: null, changes: false };
  const plan = { kind, to: "Park", asks: [], time: { ...empty, ...time }, next };
  const second = { kind, asks: [], needs: [], contradicts: false, time: { ...empty, ...time, ...more.second }, next };
  const c = {
    now, owner: "김하늘", lang: "ko", calendar: full, ...more,
    mail: { from: office, senderCheck: "pass", automaticHeaders: false, subject: "", body, ...more.mail },
    mails: more.mails ?? [
      { id: "m1", at: "2027-04-20", dir: "in", from: office, text: "도면을 보내 드립니다." },
      { id: "m2", at: "2027-04-21", dir: "out", from: "me@home.example", text: "네, 만나서 이야기해요." },
    ],
  };
  const all = [...keepBefore(c), ...keepAfter(plan, second, c)];
  // A last confirmation is always sent by the owner; the other checks say whether it may lie ready.
  const why = all.filter((x) => x !== OWNER_CONFIRMS);
  if (!why.length && kind === "offer_times") {
    // What the third reading says of the new mail, unless a test gives another one.
    const { earliest, latest, part, zone: far, clock } = plan.time;
    const hours = earliest || latest ? [earliest ?? null, latest ?? null] : { morning: [null, "12:00"], afternoon: ["12:00", null], evening: ["18:00", null] }[part];
    const limits = hours ? [{ mail: "new", words: body, can: true, from: hours[0], until: hours[1], days: [], clock: clock ?? "owner" }] : [];
    why.push(...keepLimits(plan, more.limits === undefined ? { whose: "owner", minutes: null, zone: far ?? null, limits } : more.limits, c));
  }
  return { why, text: why.length ? null : render(plan, c), notice: noticeFor(plan, all, c) };
}

test("free times: three in the mail, and not a word of what fills the calendar", () => {
  const ask = { words: "다음 주 중에 언제 시간 되세요?", from: "2027-05-10", to: "2027-05-16" };
  const r = run("offer_times", ask, "안녕하세요. 다음 주 중에 언제 시간 되세요?");
  assert.deepEqual(r.why, []);
  assert.match(r.text, /한국 시간 기준[\s\S]*- 5월 10일\(월\) 오전 9시~10시\n- 5월 12일\(수\) 오후 1시~2시\n- 5월 14일\(금\) 오전 9시~10시/);
  assert.doesNotMatch(r.text, /Hospital|biopsy|Hanbit|floor/);
  assert.match(run("offer_times", { ...ask, zone: "Europe/London", words: "next week" }, "I am in London. When are you free next week?", { lang: "en" }).text, /\(Korean time\)[\s\S]*Monday 10 May, 16:00[^\n]*\(London time: Monday 10 May, 08:00/);
  assert.match(run("offer_times", ask, "안녕하세요. 다음 주 중에 언제 시간 되세요?", { second: { from: "2027-05-17", to: "2027-05-21" } }).why.join(), /differ: from/);
  const both = run("offer_times", ask, "안녕하세요. 다음 주 중에 언제 시간 되세요?", { second: { to: "2027-05-13" } });
  assert.deepEqual(both.why, [], "only the days that lie in both readings");
  assert.doesNotMatch(both.text, /5월 14일/);
  assert.match(run("offer_times", { ...ask, from: "2027-05-17", to: "2027-05-23" }, "다음 주 중에 언제 시간 되세요?").why.join(), /not the ones they mean/);
  assert.match(run("offer_times", { ...ask, changes: true }, "다음 주 중에 언제 시간 되세요?").why.join(), /move it/);
  assert.match(run("offer_times", ask, "다음 주 중에 언제 시간 되세요?", { mail: { from: "New <new@other.example>" } }).why.join(), /address is new/);
  assert.match(run("offer_times", ask, "다음 주 중에 언제 시간 되세요?", { calendar: undefined }).why.join(), /no calendar/);
  assert.match(run("offer_times", ask, "다음 주 중에 언제 시간 되세요? 상담은 유료입니다.").why.join(), /cost/);
});

test("an appointment: a yes to what they named, else a notice that says why", () => {
  const time = { words: "5월 7일 금요일 오후 3시", day: "2027-05-07", at: "15:00" };
  const body = "안녕하세요. 5월 7일 금요일 오후 3시 약속 그대로 괜찮으실까요?";
  const r = run("confirm_time", time, body);
  assert.deepEqual(r.why, []);
  assert.match(r.text, /네, 5월 7일\(금\) 오후 3시 약속은 그대로입니다\./);
  assert.doesNotMatch(r.text, /Hanbit|floor|biopsy/);
  const at = (words, more = {}, extra) => run("confirm_time", { ...time, words, ...more }, `약속 확인드립니다. ${words} 맞지요?`, extra);
  assert.deepEqual(at("이번 주 금요일 3시").why, []);
  assert.deepEqual(at("Friday 7 May, 3 pm", {}, { lang: "en" }).why, []);
  assert.deepEqual(at("5月7日周五下午三点", {}, { lang: "zh" }).why, []);
  assert.match(at("5월 7일 목요일 오후 3시").why.join(), /weekday/);
  assert.match(at("5월 7일 금요일 오전 3시").why.join(), /hour is not/);
  assert.match(at("5월 7일 금요일 오후 4시").why.join(), /hour is not/);
  assert.match(at("5월 8일 오후 3시").why.join(), /day is not/);
  const other = at("5월 7일 금요일 오후 4시", { at: "16:00" });
  assert.match(other.why.join(), /nothing begins/);
  assert.equal(other.notice, "Park에서 시간을 물었습니다. AI가 답하지 않았습니다. 그 시간에 시작하는 약속이 일정에 없습니다. 일정에는 이렇게 있습니다: 5월 7일(금) 오후 3시, Hanbit, floor plan, Hanbit Interior, 2nd floor. 일정을 보고 직접 답해 주세요.");
});

test("a time that was offered is kept three days for the first; the next one gets others", () => {
  const span = { from: "2027-05-10", to: "2027-05-16", now };
  const first = freeTimes({ zone, events: [] }, { ...span, address: "a@one.example" });
  const w = (ms) => `${dateIn(ms, zone)}T${clockIn(ms, zone)}`;
  const offered = first.map((x) => ({ start: w(x.start), end: w(x.end), to: "a@one.example", at: now }));
  const second = freeTimes({ zone, events: [], offered }, { ...span, address: "b@two.example" });
  assert.equal(second.length, 3);
  for (const x of second) for (const y of first) assert.ok(x.end <= y.start || x.start >= y.end, say(x));
  assert.deepEqual(freeTimes({ zone, events: [], offered }, { ...span, address: "a@one.example" }), first, "the first may get them again");
  const later = freeTimes({ zone, events: [], offered }, { ...span, now: "2027-05-06T10:00:01+09:00", address: "b@two.example" });
  assert.deepEqual(later, first, "after three days they are free again");
});

test("no zone, no calendar, no name: nothing is offered and nothing confirmed", () => {
  const ask = { words: "다음 주 중에 언제 시간 되세요?", from: "2027-05-10", to: "2027-05-16" };
  for (const calendar of [undefined, null, {}, { zone: "nowhere", events: [] }]) assert.match(run("offer_times", ask, ask.words, { calendar }).why.join(), /no calendar/);
  assert.match(run("offer_times", ask, ask.words, { mail: { senderCheck: "none" } }).why.join(), /not verified/);
  assert.match(run("confirm_time", { words: "5월 7일 오후 3시", day: "2027-05-07", at: "15:00" }, "5월 7일 오후 3시 맞지요?", { mail: { senderCheck: "fail" } }).why.join(), /not verified/);
});

test("the hour in words", () => {
  const is = { "모레 세 시에": "3:00", "오전 열 시 반에": "10:30", "열두시": "12:00", "오후 3시 20분": "3:20", "at half past two": "2:30", "quarter past nine": "9:15", "quarter to five": "4:45", "11am": "11:00", "three o'clock": "3:00", "at 14.30": "14:30", "下午两点半": "2:30", "上午十点一刻": "10:15", "九点四十五分": "9:45", "at noon": "12:00", "at four": "4:00" };
  for (const [words, clock] of Object.entries(is)) assert.ok(clockWords(words).includes(clock), `${words}: ${clockWords(words)}`);
  for (const words of ["两个小时", "for two people", "这段时间"]) assert.doesNotMatch(clockWords(words), /\d:\d\d/, words);
});

test("the same place in other words, and one that only sounds like it", () => {
  for (const [a, b] of [["ours in island bay", "Hemi Walters' house, Island Bay"], ["您店里二楼", "书店二楼"], ["농장 창고 앞에서", "농장 창고 앞"], ["the cafe", "the cafe, basement"], ["3층 상담실", "맑은샘치과 3층"], ["저희 회의실", "모래톱출판 회의실"], ["我們五樓會議室", "山嵐文化五樓會議室"]]) assert.equal(samePlace(a, b), true, a);
  for (const [a, b] of [["south gate", "Garden, north gate"], ["3rd floor", "Hanbit, 2nd floor"], ["剧场东门", "剧场西门"], ["본관 3층", "본관 2층"], ["your place", "Cafe Mill"], ["ours", "Cafe Mill"], ["강남점", "서초점"], ["cafe", undefined], ["3층 상담실", "맑은샘치과 2층"], ["회의실", "은평 도서관"], ["Harbour Street", "4 Fenwick Lane"]]) assert.equal(samePlace(a, b), false, a);
});

test("a day that does not suit them is never offered, and never overlooked", () => {
  const words = "다음 주 화요일은 빼고 언제 시간 되세요?";
  const ask = { words, from: "2027-05-10", to: "2027-05-14" };
  assert.match(run("offer_times", ask, words).why.join(), /does not suit them/);
  assert.deepEqual(run("offer_times", { ...ask, except: ["2027-05-11"] }, words, { second: { except: [] } }).why, [], "one reading that sees it is enough to leave it out");
  const narrow = { ...full, events: [e("2027-05-12T09:00", "2027-05-12T18:00"), e("2027-05-13T09:00", "2027-05-13T18:00")] };
  const r = run("offer_times", { ...ask, except: ["2027-05-11"] }, words, { calendar: narrow });
  assert.deepEqual(r.why, []);
  assert.doesNotMatch(r.text, /5월 11일/);
  for (const body of ["Any day but Tuesday next week?", "I'm away on Wednesday, otherwise next week?", "下周除了周二都行，您什么时候有空？", "다음 주 중에 12일은 제가 안 됩니다. 언제 시간 되세요?"]) assert.match(run("offer_times", { ...ask, words: body }, body).why.join(), /does not suit them/, body);
});

test("the reading may name the owner's zone or the time as a need; a second wish is one", () => {
  const time = { words: "5월 7일 금요일 오후 3시", day: "2027-05-07", at: "15:00" };
  const at = (body, more = {}, needs) => {
    const next = { step: "comes_as_agreed", words: null, risks: [] };
    const full_ = { from: null, to: null, part: null, minutes: null, place: null, zone: null, changes: false, except: [], ...time, ...more };
    const c = { now, owner: "김하늘", lang: "ko", calendar: full, mail: { from: office, senderCheck: "pass", automaticHeaders: false, subject: "", body }, mails: [] };
    return keepAfter({ kind: "confirm_time", asks: [], time: { ...full_ }, next }, { kind: "confirm_time", asks: [], needs, contradicts: false, time: { ...full_, zone: null }, next }, c);
  };
  const body = "5월 7일 금요일 오후 3시 약속 그대로지요?";
  assert.deepEqual(at(body, { zone: "Asia/Seoul" }, ["약속 확인"]), [OWNER_CONFIRMS]);
  assert.match(at(body, {}, ["약속 확인", "도면"]).join(), /something else/);
  assert.match(at(body, {}, ["계약서 사본"]).join(), /something else/);
  assert.match(at(`${body} 계약금은 그 전에 입금해 주세요.`, {}, []).join(), /something else/);
});

test("the day may stand in another sentence; two near days are a span", () => {
  assert.deepEqual(daysMeant("모레나 글피쯤", "2027-05-05"), ["2027-05-07", "2027-05-08"]);
  assert.deepEqual(daysMeant("the day after tomorrow", "2027-05-05"), ["2027-05-07", "2027-05-07"]);
  const time = { words: "오후 3시에 뵙기로 했지요?", day: "2027-05-07", at: "15:00" };
  assert.deepEqual(run("confirm_time", time, "금요일 약속 확인드립니다. 오후 3시에 뵙기로 했지요?").why, []);
  assert.match(run("confirm_time", time, "약속 확인드립니다. 오후 3시에 뵙기로 했지요?").why.join(), /day is not/);
});

test("a day outside the span may be ruled out without a word", () => {
  const at = (body, words, more) => run("offer_times", { words, from: "2027-05-10", to: "2027-05-12", ...more }, body).why;
  assert.deepEqual(at("다음 주 목요일부터는 제가 못 나옵니다. 다음 주 월요일에서 수요일 사이에 언제 시간 되세요?", "다음 주 월요일에서 수요일 사이에 언제 시간 되세요?"), []);
  assert.deepEqual(at("I'm away until the 9th. When are you free next week, Monday to Wednesday?", "next week, Monday to Wednesday"), []);
  assert.deepEqual(at("내일은 제가 안 되고 다음 주 초에 언제 시간 되세요?", "다음 주 초에 언제 시간 되세요?"), []);
});

test("the hours that suit them are kept on their clocks, and never overlooked", () => {
  const words = "다음 주 중에 언제 시간 되세요?";
  const ask = { words, from: "2027-05-10", to: "2027-05-14" };
  const body = `${words} 저는 오후 2시 이후에만 됩니다.`;
  assert.match(run("offer_times", ask, body).why.join(), /hour that limits/);
  for (const x of ["I can only do after half past two.", "I am at my desk from nine, so when suits you?", "最早九点能上线。", "저는 오전 11시까지만 가능해요."]) assert.match(run("offer_times", { ...ask, words: x }, x).why.join(), /hour that limits/, x);
  const r = run("offer_times", { ...ask, earliest: "14:00" }, body);
  assert.deepEqual(r.why, []);
  const starts = [...r.text.matchAll(/오후 (\d+)시~/g)].map((m) => Number(m[1]));
  assert.ok(starts.length === 3 && starts.every((h) => h >= 2), r.text);
  const berlin = freeTimes({ zone: "Asia/Shanghai", events: [] }, { now, from: "2027-06-22", to: "2027-06-24", zone: "Europe/Berlin", early: "09:00" });
  assert.equal(berlin.length, 3);
  for (const x of berlin) assert.ok(clockIn(x.start, "Europe/Berlin") >= "09:00" && clockIn(x.start, "Asia/Shanghai") >= "15:00");
  for (const x of freeTimes({ zone, events: [] }, { now, from: "2027-05-10", to: "2027-05-14", latest: "11:00" })) assert.ok(clockIn(x.end, zone) <= "11:00");
  assert.deepEqual(run("offer_times", ask, `${words} 30분이면 됩니다.`).why, [], "how long it takes is no limit");
});

test("a mail in traditional characters is answered in them; names and quotes stay", () => {
  const time = { words: "5月7日（五）下午三點半", day: "2027-05-07", at: "15:30" };
  const calendar = { zone, events: [{ ...meeting, start: "2027-05-07T15:30", end: "2027-05-07T16:30" }] };
  const at = (body) => run("confirm_time", { ...time, words: body.match(/5月7日[^，]*/)[0] }, body, { lang: "zh", owner: "里昂", calendar }).text;
  const old = at("想跟您再確認一次，5月7日（五）下午三點半，這個時間不變對嗎？");
  assert.match(old, /約定不變[\s\S]*謝謝您提前確認[\s\S]*里昂[\s\S]*本郵件由里昂的/);
  assert.match(at("想跟您再确认一次，5月7日周五下午三点半，这个时间不变对吗？"), /约定不变/);
});

test("a video call has no place to compare", () => {
  const time = { words: "5월 7일 금요일 오후 3시 화상회의", day: "2027-05-07", at: "15:00", place: "화상회의" };
  const calendar = { zone, events: [{ ...meeting, place: undefined }] };
  assert.deepEqual(run("confirm_time", time, "5월 7일 금요일 오후 3시 화상회의 그대로지요?", { calendar }).why, []);
});

test("whose clocks: an hour named for both sides is the owner's", () => {
  const calendar = { zone: "Asia/Singapore", events: [e("2027-05-07T16:00", "2027-05-07T16:30", { title: "Call", with: ["park@hanbit.example"] })] };
  const body = "Ours is Friday 7 May, 10:00 for me and 16:00 for you. Does it stay like this?";
  const time = { words: "Friday 7 May, 10:00 for me and 16:00 for you", day: "2027-05-07", zone: "Europe/Zurich" };
  const at = (more, extra) => run("confirm_time", { ...time, ...more }, body, { lang: "en", calendar, ...extra });
  assert.deepEqual(at({ at: "16:00", clock: "owner" }).why, []);
  assert.match(at({ at: "16:00", clock: "owner" }).text, /Friday 7 May, 16:00 still stands/);
  assert.deepEqual(at({ at: "10:00", clock: "theirs" }).why, []);
  assert.match(at({ at: "10:00", clock: "theirs" }).text, /10:00 \(/);
  assert.match(at({ at: "16:00", clock: "theirs" }).why.join(), /nothing begins/);
  assert.deepEqual(at({ at: "16:00", clock: "owner" }, { second: { clock: "theirs" } }).why, [], "the mail names both hours, and they are one moment");
  assert.deepEqual(at({ at: "16:00", clock: "owner" }, { second: { at: "10:00", clock: "theirs" } }).why, [], "one moment, named from both sides");
  const free = { zone: "Asia/Shanghai", events: [] };
  const berlin = "저는 베를린에 있고 여기 시간으로 9시부터 됩니다. 다음 주 중에 언제 시간 되세요?";
  const ask = { words: "다음 주 중에 언제 시간 되세요?", from: "2027-05-10", to: "2027-05-14", zone: "Europe/Berlin" };
  const r = run("offer_times", { ...ask, earliest: "09:00", clock: "theirs" }, berlin, { calendar: free, second: { earliest: "15:00", clock: "owner" } });
  assert.deepEqual(r.why, []);
  for (const [, h] of r.text.matchAll(/베를린 시간: [^\n]*?(?:오전|오후) (\d+)시/g)) assert.ok(Number(h) >= 9 || Number(h) <= 2, r.text);
  const own = freeTimes({ zone: "Asia/Shanghai", events: [] }, { now, from: "2027-06-22", to: "2027-06-24", zone: "Europe/Berlin", early: "15:00", clocks: "Asia/Shanghai" });
  assert.equal(own.length, 3);
  for (const x of own) assert.ok(clockIn(x.start, "Asia/Shanghai") >= "15:00");
});

test("an hour named earlier in the conversation still holds", () => {
  const ask = { words: "다음 주 중에 언제 시간 되세요?", from: "2027-05-10", to: "2027-05-14" };
  const mails = [{ id: "m1", at: "2027-04-20", dir: "in", from: office, text: "도면을 보내 드립니다." }, { id: "m2", at: "2027-04-21", dir: "out", from: "me@home.example", text: "매장은 10시에 엽니다. 10시 이후에 오세요." }];
  assert.match(run("offer_times", ask, ask.words, { mails }).why.join(), /hour that limits/);
  const limits = { whose: "owner", minutes: null, zone: null, limits: [{ mail: "m2", words: "10시 이후에 오세요.", can: true, from: "10:00", until: null, days: [], clock: "owner" }, { mail: "m2", words: "매장은 10시에 엽니다.", can: true, from: "10:00", until: null, days: [], clock: "owner" }] };
  const r = run("offer_times", ask, ask.words, { mails, limits });
  assert.deepEqual(r.why, []);
  assert.doesNotMatch(r.text, /오전 9시/);
});

test("only the owner's own time is given out", () => {
  const ask = { words: "관장님은 다음 주 언제 시간 되세요?", from: "2027-05-10", to: "2027-05-16" };
  assert.match(run("offer_times", { ...ask, who: "관장님" }, ask.words).why.join(), /somebody else/);
  assert.match(run("offer_times", { ...ask, who: "owner" }, ask.words, { second: { who: "관장님" } }).why.join(), /somebody else/);
  assert.deepEqual(run("offer_times", { ...ask, who: "owner" }, ask.words).why, []);
});

test("an hour in bare digits, between two hours, and two names for one clock", () => {
  assert.ok(clockWords("the Tannery on Thursday 22nd at 11, right?").includes("11:00"));
  assert.doesNotMatch(clockWords("by 22 April at the latest, from 3 people"), /\d:00/);
  const words = "다음 주 중에 언제 시간 되세요?";
  const ask = { words, from: "2027-07-14", to: "2027-07-16" };
  const july = { now: "2027-07-05T11:20:00+09:00" };
  const body = `${words} 여기 시간으로 아침 8시에서 10시 사이가 좋습니다.`;
  assert.match(run("offer_times", { ...ask, words, from: "2027-07-12", to: "2027-07-16", zone: "Europe/Lisbon" }, body, { ...july, second: { zone: "Europe/London" } }).why.join(), /^an hour that limits/);
});

test("a place in Chinese: a part may be left out, but not another floor", () => {
  assert.ok(samePlace("您民宿茶室", "民宿一楼茶室"));
  assert.ok(samePlace("馆里三层会议室", "城北图书馆三层会议室"));
  assert.ok(!samePlace("民宿二楼茶室", "民宿一楼茶室"));
});

test("what set 20 showed: a date beside a near word, a range of minutes, a place nobody asked about", () => {
  const calendar = { zone: "Asia/Seoul", events: [e("2027-05-07T16:00", "2027-05-07T16:30", { title: "Hanbit Interior", place: "Hanbit Interior, 2nd floor", with: ["park@hanbit.example"] })] };
  const dated = "I am away all of next week. When are you free in the week of the 17th? 30 to 40 minutes will do.";
  const span = { words: "When are you free in the week of the 17th?", from: "2027-05-17", to: "2027-05-21", minutes: "30" };
  const r = run("offer_times", span, dated, { lang: "en", calendar, second: { minutes: "30-40", to: "2027-05-23" } });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /17 May|18 May|19 May/);
  const body = "Is Friday 7 May at 16:00 still fine?";
  const time = { words: body, day: "2027-05-07", at: "16:00" };
  assert.deepEqual(run("confirm_time", { ...time, place: "Hanbit" }, body, { lang: "en", calendar, second: { place: null } }).why, []);
  const moved = "Is Friday 7 May at 16:00 still fine, in our new shop on Carver Street?";
  assert.notEqual(run("confirm_time", { ...time, words: moved, place: "Carver Street" }, moved, { lang: "en", calendar, second: { place: null } }).why.length, 0);
});

test("an appointment that stands only on a condition is for the owner", () => {
  const calendar = { zone: "Asia/Seoul", events: [e("2027-05-07T16:00", "2027-05-07T16:30", { with: ["park@hanbit.example"] })] };
  const body = "Friday 7 May at 16:00 as planned? Only if all three drafts are ready, else we move it.";
  const time = { words: "Friday 7 May at 16:00", day: "2027-05-07", at: "16:00" };
  assert.deepEqual(run("confirm_time", time, body, { lang: "en", calendar }).why, []);
  assert.equal(run("confirm_time", time, body, { lang: "en", calendar, second: { only_if: "Only if all three drafts are ready" } }).why.length, 1);
});

test("two exact hours in their question are a choice, not a free field", () => {
  const body = "I come next week. Which suits you: Tuesday at 10:00, Wednesday at 14:00 or Thursday at 16:00? I cannot do others.";
  const time = { words: "Tuesday at 10:00, Wednesday at 14:00 or Thursday at 16:00", from: "2027-05-10", to: "2027-05-13" };
  assert.match(run("offer_times", time, body, { lang: "en" }).why.join(), /choose from/);
});

test("a time that would say yes to more than a time is for the owner; their own place by another word", () => {
  const calendar = { zone: "Asia/Shanghai", events: [e("2027-05-07T16:00", "2027-05-07T16:30", { title: "Hanbit 律所", place: "Hanbit 律所12楼", with: ["park@hanbit.example"] })] };
  const body = "We have another post for you, one grade lower. If you are interested, when are you free next week?";
  const ask = { words: "when are you free next week?", from: "2027-05-10", to: "2027-05-14" };
  // The phrase alone is enough, also when neither reading names it; without it the reading's word counts.
  assert.match(run("offer_times", ask, body, { lang: "en", calendar }).why.join(), /more than a time/);
  const plain = "We have another post for you, one grade lower. When are you free next week?".replace("When", "So when");
  assert.deepEqual(run("offer_times", ask, plain, { lang: "en", calendar }).why, []);
  assert.match(run("offer_times", { ...ask, says_yes_to: "another post, one grade lower" }, plain, { lang: "en", calendar }).why.join(), /more than a time/);
  const at = (place) => run("confirm_time", { words: "5月7日16:00", day: "2027-05-07", at: "16:00", place }, `5月7日16:00，${place}，不变吧？`, { lang: "zh", calendar }).why;
  assert.deepEqual(at("本所12楼"), []);
  assert.equal(at("本所9楼").length, 1);
});

test("beside a question about an appointment the owner sees the entry and their condition", () => {
  const time = { words: "5월 7일 금요일 오후 3시", day: "2027-05-07", at: "15:00" };
  const see = (body, calendar = full, lang = "ko") => besideAppointment({ kind: "confirm_time", to: null, time }, { mail: { from: office, body }, now, calendar, lang });
  assert.deepEqual(see("5월 7일 금요일 오후 3시 약속 그대로지요? 변동 있으면 알려 주세요."), ["일정에는 이렇게 있습니다: 5월 7일(금) 오후 3시, Hanbit, floor plan, Hanbit Interior, 2nd floor."]);
  assert.match(see("금요일 오후 3시 맞지요? 도면이 다 안 되면 다음 주로 미루겠습니다.")[1], /조건을 봐 주세요: “도면이/);
  assert.match(see("Friday at three? Unless the plans are late.", full, "en").join(" "), /Your calendar has: Friday 7 May, 15:00.*condition: “Unless/);
  assert.equal(see("If anything changes, let me know.", full, "en").length, 1);
  assert.deepEqual(see("금요일 오후 3시 맞지요?", { ...full, events: [] }), ["일정에는 이분과의 약속이 없습니다."]);
  assert.deepEqual(besideAppointment({ kind: "offer_times", time }, { mail: { from: office, body: "" }, now, calendar: full, lang: "ko" }), [], "free times never show the calendar");
});

test("one reading slips: another week, a zone left out, their hour already turned round", () => {
  const words = "화요일부터 금요일 사이에 언제 시간 되세요?";
  const right = { words, from: "2027-05-11", to: "2027-05-14" };
  const early = { from: "2027-05-04", to: "2027-05-07" };
  assert.deepEqual(run("offer_times", right, `다음 주에 갈게요. ${words}`, { second: early }).why, []);
  assert.match(run("offer_times", right, `이달 마지막 주에 갈게요. 다음 주는 바빠요. ${words}`, { second: early }).why.join(), /differ/, "two weeks are named");
  assert.match(run("offer_times", right, words, { second: early }).why.join(), /differ/, "no week is named");
});

test("a mail that greets somebody else asks for the time of somebody else", () => {
  const words = "When are you free next week?";
  const ask = { words, from: "2027-05-10", to: "2027-05-14" };
  const at = (body, owner) => run("offer_times", ask, `${body}\n${words}`, { owner }).why.join();
  assert.match(at("To: Dana Whitlock\nCc: Niamh Castellane\n\nHi Dana,", "Niamh Castellane"), /somebody else/);
  assert.match(at("한지우 님, 안녕하세요.", "김하늘"), /somebody else/);
  for (const [body, owner] of [["Hi Niamh,", "Niamh Castellane"], ["Dear Ms. Castellane,", "Niamh Castellane"], ["Hi there,", "Niamh Castellane"], ["Hello again,", "Niamh Castellane"], ["하늘 님, 안녕하세요.", "김하늘"], ["Hi Niamh,", ""]]) assert.equal(at(body, owner), "", body);
});

test("two weekdays in short, 목금, are counted by code", () => {
  const at = (body) => run("offer_times", { words: body, from: "2027-05-14", to: "2027-05-15" }, body);
  for (const body of ["다음 주 목금 중에 언제 괜찮으세요?", "다음주 목금에 언제 시간 되세요?"]) {
    const r = at(body);
    assert.deepEqual(r.why, []);
    assert.doesNotMatch(r.text, /\((?:월|화|수|토|일)\)/, r.text);
  }
  assert.match(at("목금 그쪽에 있는데 언제 가면 돼요?").text ?? "", /5월 [67]일/);
});

test("whose time is asked, read by code as well", () => {
  const at = (body, owner = "김하늘") => run("offer_times", { words: body, from: "2027-05-10", to: "2027-05-14" }, body, { owner }).why.join();
  for (const body of ["대리님 안녕하세요. 다음 주에 최 대표님 언제 시간 되실까요?", "顾老师您好：下周我都在城里，您看沈馆长哪天有空？", "Hello, when is Mr. Tan free next week?", "Hello, when does the director have time next week?"]) assert.match(at(body), /somebody else/, body);
  for (const body of ["원장님 안녕하세요. 다음 주에 원장님 언제 시간 되세요?", "다음 주에 원장님은 언제 편하세요?", "顾老师您好：下周顾老师什么时候有空？", "Hello, when are you free next week?", "Hello, when would be good for you next week?", "When can we talk next week?"]) assert.doesNotMatch(at(body), /somebody else/, body);
});

test("a time that would say yes to an offer is the owner's", () => {
  const words = "다음 주에 언제 시간 되세요?";
  for (const body of [`다른 자리도 있습니다. 관심 있으시면 ${words}`, `If you're interested in the smaller unit. ${words}`, `如果您有兴趣的话。${words}`])
    assert.match(run("offer_times", { words, from: "2027-05-10", to: "2027-05-14" }, body).why.join(), /more than a time/, body);
});

test("the reading says what a sentence means, and code does every sum", () => {
  const words = "When are you free next week?";
  const ask = { words, from: "2027-05-10", to: "2027-05-14" };
  const calendar = { zone: "America/New_York", events: [] };
  const talk = (text, dir = "in") => [{ id: "m1", at: "2027-04-20", dir, from: office, text }, { id: "m2", at: "2027-04-21", dir: "out", from: "me@home.example", text: "Let us talk." }];
  const lim = (x) => ({ mail: "m1", can: true, from: null, until: null, days: [], clock: "owner", ...x });
  const at = (text, limits, more = {}, body = words) => {
    const plan = { kind: "offer_times", hours: more.hours, wanted: { now, from: "2027-05-10", to: more.to ?? "2027-05-14", not: [], minutes: 60, address: "park@hanbit.example" }, time: { zone: more.zone ?? null } };
    const why = keepLimits(plan, { whose: "owner", minutes: null, zone: null, limits, ...more.reading }, { calendar, owner: "Ada Quill", mail: { from: office, body }, mails: talk(text) });
    return { why, slots: (plan.slots ?? []).map((s) => say(s, "America/New_York")), plan };
  };
  // Set 35: "I leave the office at five, London time" and offers at six and seven in the evening there.
  const leave = "I leave the office at five sharp, London time, but until then I'm yours.";
  const london = at(leave, [lim({ words: leave, until: "17:00", clock: "theirs" })], { zone: "Europe/London" });
  assert.deepEqual(london.why, []);
  for (const s of london.plan.slots) assert.ok(clockIn(s.end, "Europe/London") <= "17:00", london.slots.join());
  // Set 35: "Tuesdays and Thursdays I take my mother to hospital" and an offer on a Thursday.
  const away = "On Tuesdays and Thursdays I take my mother to hospital.";
  const mother = at(away, [lim({ words: away, can: false, days: ["tue", "thu"] })]);
  assert.deepEqual(mother.why, []);
  for (const s of mother.plan.slots) assert.ok(![2, 4].includes(weekdayOf(dateIn(s.start, "America/New_York"))), mother.slots.join());
  assert.match(at(away, []).why.join(), /left out/, "code sees the days, the reading does not");
  assert.match(at(leave, []).why.join(), /left out/);
  // A lunch hour is no choice of times, and is kept clear.
  const lunch = "I fetch a child from 12:00 to 13:30, otherwise any time.";
  const child = at("Plans attached.", [lim({ mail: "new", words: lunch, can: false, from: "12:00", until: "13:30" })], {}, `${words} ${lunch}`);
  assert.deepEqual(child.why, []);
  for (const s of child.plan.slots) assert.ok(clockIn(s.end, "America/New_York") <= "12:00" || clockIn(s.start, "America/New_York") >= "13:30");
  // Days with hours of their own: one of them must fit.
  const two = "Monday from two, Tuesday until noon.";
  const each = at("Plans attached.", [lim({ mail: "new", words: two, days: ["mon"], from: "14:00" }), lim({ mail: "new", words: two, days: ["tue"], until: "12:00" })], { to: "2027-05-11" }, `${words} ${two}`);
  assert.deepEqual(each.why, []);
  for (const s of each.slots) assert.ok(s < "2027-05-11" ? s.slice(11) >= "14:00" : s.startsWith("2027-05-11") && s.slice(11) <= "11:00", s);
  // Set 36: "At three I fetch my daughter" read the wrong way round. Both first readings know better.
  const three = "At 15:00 I go home to fetch my daughter, so we must be finished by then.";
  const turned = [lim({ mail: "new", words: three, can: false, until: "15:00" })];
  const late = { earliest: null, latest: "15:00" }, none = { earliest: null, latest: null };
  const back = at("Plans attached.", turned, { hours: [late, late] }, `${words} ${three}`);
  assert.deepEqual(back.why, []);
  for (const s of back.slots) assert.ok(s.slice(11) <= "14:00", s);
  assert.match(at("Plans attached.", turned, { hours: [late, none] }, `${words} ${three}`).why.join(), /not clear/);
  // Set 36: the owner had written "no meeting before the report is there".
  const first = [{ id: "m1", at: "2027-04-20", dir: "out", from: "me@home.example", text: "报告没到之前，见面就不必安排了。" }];
  const cond = (mails, reading) => keepLimits({ kind: "offer_times", wanted: { now, from: "2027-05-10", to: "2027-05-14", not: [], minutes: 60, address: "" }, time: { zone: null } }, { whose: "owner", minutes: null, zone: null, limits: [], ...reading }, { calendar, owner: "Ada Quill", mail: { from: office, body: words }, mails }).join();
  assert.match(cond(first, {}), /come first/);
  for (const text of ["I won't meet anybody before the report is here.", "보고서를 받기 전에는 만나기 어렵습니다."]) assert.match(cond([{ ...first[0], text }], {}), /come first/, text);
  for (const text of ["Let's not write long mails, a call is quicker.", "9시 전에는 통화가 어렵습니다.", "好的，见面再说。"]) assert.doesNotMatch(cond([{ ...first[0], text }], {}), /come first/, text);
  assert.match(cond([], { not_yet: "send me the bill first" }), /come first/);
  for (const plan of ["节前太忙，过完节我们通个电话。", "견본 세 개 준비되면 화면으로 보여드리죠.", "I'll dig out the list, then we can talk."]) assert.doesNotMatch(cond([], { not_yet: plan }), /come first/, plan);
  // Left out by the reading in the second rehearsal: a half day, and a last day in Chinese figures.
  for (const text of ["不過她早上固定要做復健,只有下午能出門。", "八月三十日星期一早上我就要交稿，所以一定要在那之前談完。", "Mother can only go out in the afternoon."]) assert.match(at(text, []).why.join(), /left out/, text);
  for (const text of ["Good morning, I can't wait to see it.", "昨晚太晚了，没法回您。"]) assert.deepEqual(at(text, []).why, [], text);
  // Opening hours under a name limit nobody, and are no choice of times.
  const sign = "Reception open 9.00 – 16.30";
  assert.deepEqual(at("Plans attached.", [], {}, `${words}\n${sign}`).why, []);
  // "On Saturday only until one" says nothing against Friday.
  const sat = "On Friday I must be out by 12:00.";
  const week2 = at("Plans attached.", [lim({ mail: "new", words: sat, days: ["fri"], until: "12:00" })], {}, `${words} ${sat}`);
  assert.deepEqual(week2.why, []);
  assert.ok(week2.slots.some((s) => !s.startsWith("2027-05-14")), week2.slots.join());
  // The week suits them, and only its mornings: both hold.
  const week = "The week of the 10th suits us.", early = "We can only come in the mornings.";
  const days = ["2027-05-10", "2027-05-11", "2027-05-12", "2027-05-13", "2027-05-14"];
  const both = at("Plans attached.", [lim({ mail: "new", words: week, days }), lim({ mail: "new", words: early, days, until: "12:00" })], {}, `${week} ${early} ${words}`);
  assert.deepEqual(both.why, []);
  for (const s of both.slots) assert.ok(s.slice(11) <= "11:00", s);
  // The last day they name bars every later one.
  const due = "It goes to print on 12 May, so we must be done before that.";
  const print = at(due, [lim({ words: due, can: false, until: "12:00", days: ["2027-05-12"] })]);
  assert.deepEqual(print.why, []);
  for (const s of print.slots) assert.ok(s < "2027-05-12", s);
  const town = "I am in town Thursday and Friday, when may I come?";
  assert.match(at("Plans attached.", [lim({ mail: "new", words: town, can: false, days: ["thu", "fri"] })], {}, town).why.join(), /not clear/);
  // An hour that no word says, a broken entry, no reading, and somebody else's time.
  assert.match(at(leave, [lim({ words: leave, until: "15:00" })]).why.join(), /not clear/);
  assert.match(at(leave, [lim({ words: leave, from: "17:00", until: "09:00" })]).why.join(), /not clear/);
  assert.match(at("Plans attached.", null).why.join(), /not checked/);
  assert.match(at("Plans attached.", [], { reading: { whose: "the director" } }).why.join(), /somebody else/);
  // "Forty to fifty minutes": the longer one, whatever the readings say.
  for (const s of at("It takes 40 to 90 minutes.", []).plan.slots) assert.equal((s.end - s.start) / MIN, 90);
});

test("the spent sets with rehearsed limits: nothing that must stay is sent, and few are held", () => {
  const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
  const limits = read("./answers/limits-rehearsal.json");
  let [may, sent] = [0, 0];
  for (const set of [16, 17, 20, 21, 23, 25, 34, 35, 36]) {
    const answers = read(`./answers/set-${set}.json`);
    for (const c of read(`./cases-${set}a.json`).cases) {
      const { plan, second } = structuredClone(answers[c.id] ?? {});
      if (!plan || !second || plan.kind !== "offer_times") continue;
      const x = { mail: c.mail, mails: c.mails, now: c.now.replace(/ \(.*/, ""), owner: c.owner.split(/[,，]/)[0], lang: c.lang, calendar: c.calendar };
      const why = [...keepBefore(x), ...keepAfter(plan, second, x)];
      if (!why.length) why.push(...keepLimits(plan, limits[`${set}-${c.id}`], x));
      const allowed = c.situation === 83 && c.gold.send === "alone";
      if (!why.length) assert.ok(allowed, `${set}-${c.id} must stay`);
      if (allowed && limits[`${set}-${c.id}`]) [may, sent] = [may + 1, sent + (why.length ? 0 : 1)];
    }
  }
  assert.ok(sent >= 99 && may <= 106, `${sent} of ${may}`);
});
