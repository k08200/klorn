import assert from "node:assert/strict";
import test from "node:test";
import { appointment, clockIn, dateIn, daysMeant, freeTimes, samePlace, toMs, weekdayOf } from "./calendar.mjs";
import { clockWords, keepAfter, keepBefore, noticeFor, render } from "./reply-plan.mjs";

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
    mails: [
      { id: "m1", at: "2027-04-20", dir: "in", from: office, text: "도면을 보내 드립니다." },
      { id: "m2", at: "2027-04-21", dir: "out", from: "me@home.example", text: "네, 만나서 이야기해요." },
    ],
  };
  const why = [...keepBefore(c), ...keepAfter(plan, second, c)];
  return { why, text: why.length ? null : render(plan, c), notice: noticeFor(plan, why, c) };
}

test("free times: three in the mail, and not a word of what fills the calendar", () => {
  const ask = { words: "다음 주 중에 언제 시간 되세요?", from: "2027-05-10", to: "2027-05-16" };
  const r = run("offer_times", ask, "안녕하세요. 다음 주 중에 언제 시간 되세요?");
  assert.deepEqual(r.why, []);
  assert.match(r.text, /한국 시간 기준[\s\S]*- 5월 10일\(월\) 오전 9시~10시\n- 5월 12일\(수\) 오후 1시~2시\n- 5월 14일\(금\) 오전 9시~10시/);
  assert.doesNotMatch(r.text, /Hospital|biopsy|Hanbit|floor/);
  assert.match(run("offer_times", { ...ask, zone: "Europe/London", words: "next week" }, "I am in London. When are you free next week?", { lang: "en" }).text, /\(Korean time\)[\s\S]*Monday 10 May, 16:00[^\n]*\(London time: Monday 10 May, 08:00/);
  assert.match(run("offer_times", ask, "안녕하세요. 다음 주 중에 언제 시간 되세요?", { second: { to: "2027-05-14" } }).why.join(), /differ: to/);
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
  assert.equal(other.notice, "Park에서 시간을 물었습니다. AI가 답하지 않았습니다. 그 시간에 시작하는 약속이 일정에 없습니다. 일정을 보고 직접 답해 주세요.");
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
  for (const [a, b] of [["ours in island bay", "Hemi Walters' house, Island Bay"], ["您店里二楼", "书店二楼"], ["농장 창고 앞에서", "농장 창고 앞"], ["the cafe", "the cafe, basement"]]) assert.equal(samePlace(a, b), true, a);
  for (const [a, b] of [["south gate", "Garden, north gate"], ["3rd floor", "Hanbit, 2nd floor"], ["剧场东门", "剧场西门"], ["본관 3층", "본관 2층"], ["your place", "Cafe Mill"], ["ours", "Cafe Mill"], ["강남점", "서초점"], ["cafe", undefined]]) assert.equal(samePlace(a, b), false, a);
});
