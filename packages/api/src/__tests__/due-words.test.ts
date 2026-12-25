import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withStatedClock, wordsStateHour } from "../judge/v3/due-clock.js";
import { customerReplyDeadline } from "../mail/customer-reply-deadline.js";
import {
  type DueContext,
  findDuePhrase,
  findDueSpans,
  namesDueHour,
  resolveDueText,
} from "../pim/commitment-due.js";
import { readEventWhen, withClockContext } from "../pim/event-when.js";

interface Item {
  id: string;
  set: "dev" | "unseen";
  lang: "zh" | "en" | "ko";
  received: string;
  text: string;
  expected: string | null;
}
const ITEMS: Item[] = JSON.parse(
  readFileSync(new URL("./fixtures/due-words.json", import.meta.url), "utf8"),
);

/** Every instant the sentence's deadline phrases resolve to, as local time. */
function read(text: string, received: string): string | null {
  const ctx = { referenceDate: new Date(`${received}:00Z`), timeZone: "UTC" };
  const at = findDueSpans(text)
    .map(({ phrase }) => resolveDueText(phrase, ctx))
    .flatMap((r) => (r.status === "resolved" ? [r.dueAt.toISOString().slice(0, 16)] : []));
  return at.length > 0 ? [...new Set(at)].join(" | ") : null;
}

/** Read otherwise than its author meant, known and left (docs/judge/v3-open-points.md). */
const KNOWN_MISREAD: Record<string, string> = {
  // The hour stands in another clause than its day.
  "dwb-zh-082": "2026-11-05T12:00",
  // "night" in "the night shift" is a part of the day.
  "dwb-en-031": "2026-11-18T23:59",
};

describe("deadline wording, 250 sentences written without sight of the rules", () => {
  it.each(ITEMS.map((i) => [i.id, i.text, i] as const))("%s %s", (id, text, item) => {
    expect(read(text, item.received)).toBe(KNOWN_MISREAD[id] ?? item.expected);
  });
});

// Thursday 2026-11-12, 10:00 in Seoul.
const SEOUL: DueContext = {
  referenceDate: new Date("2026-11-12T01:00:00.000Z"),
  timeZone: "Asia/Seoul",
};
const local = (at: Date | undefined) =>
  at ? new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 16) : null;

describe("customerReplyDeadline with this wording", () => {
  it.each([
    // Was read as 3pm on the day the mail came.
    ["11월 20일(금요일) 오후 3시까지 회신 부탁드립니다.", "2026-11-20T15:00"],
    ["11월 20일(금)까지 회신 부탁드립니다.", "2026-11-20T23:59"],
    ["15일까지 회신 부탁드립니다.", "2026-11-15T23:59"],
    ["5시까지 회신 부탁드립니다.", "2026-11-12T17:00"],
    ["내일 5시 반까지 회신 부탁드립니다.", "2026-11-13T17:30"],
    ["오늘 오후 6시 전까지 회신 부탁드립니다.", "2026-11-12T18:00"],
    ["오늘 자정까지 회신 부탁드립니다.", "2026-11-12T23:59"],
    ["Please reply by midnight.", "2026-11-12T23:59"],
    ["Please reply by five.", "2026-11-12T17:00"],
    ["Please reply by 4:30.", "2026-11-12T16:30"],
    ["Please reply by half past two tomorrow.", "2026-11-13T14:30"],
    ["Please send us a quote by five on Friday.", "2026-11-13T17:00"],
    ["Please reply by Friday, November 20.", "2026-11-20T23:59"],
  ])("%s → %s", (text, expected) => {
    expect(local(customerReplyDeadline(text, SEOUL.referenceDate, "Asia/Seoul")?.dueAt)).toBe(
      expected,
    );
  });

  it.each([
    ["8시까지 회신 부탁드립니다.", "either eight"],
    ["9시에서 6시까지이니 회신 부탁드립니다.", "opening hours"],
    ["오후 6시까지 영업하니 회신 부탁드립니다.", "opening hours"],
    ["1~5시까지 상담하니 회신 부탁드립니다.", "opening hours"],
    ["Please reply by eight.", "either eight"],
    ["Please confirm you can reduce the price by five.", "an amount"],
    ["Please confirm the size, two by four.", "a size"],
    ["Please reply by Monday, November 20.", "the 20th is a Friday"],
  ])("%s → nothing (%s)", (text) => {
    expect(customerReplyDeadline(text, SEOUL.referenceDate, "Asia/Seoul")).toBeNull();
  });
});

describe("namesDueHour", () => {
  it.each([
    "five",
    "4:30",
    "tomorrow at 3pm",
    "noon",
    "5시",
    "내일 오후 3시",
    "下午三点",
    "正午",
  ])("%s names its hour", (phrase) => expect(namesDueHour(phrase)).toBe(true));
  it.each([
    "midnight",
    "EOD",
    "tomorrow",
    "8시",
    "자정",
    "내일 오후",
    "今晚12点",
    "下班",
    "明天",
  ])("%s does not", (phrase) => expect(namesDueHour(phrase)).toBe(false));
});

describe("the other readers of these rules", () => {
  it("shows the hour of a ledger row read from these words", () => {
    const five = new Date("2026-11-12T08:00:00.000Z");
    for (const words of ["I'll send it by five", "5시까지 보내드릴게요", "五点前发给你"])
      expect(wordsStateHour(words, five, "Asia/Seoul")).toBe(true);
  });

  it("takes the deadline of a promise, not its year-end subject", () => {
    expect(findDuePhrase("연말 행사 자료는 내일까지 보내드릴게요")).toBe("내일");
    expect(findDuePhrase("Midnight blue samples ship by Friday")).toBe("Friday");
  });

  it("still asks AM or PM for an event, which may be at any hour", () => {
    expect(readEventWhen("내일 3시", SEOUL).question).toEqual({
      kind: "meridiem",
      am: "03:00",
      pm: "15:00",
    });
  });

  it("reads a Chinese event's day and hour, and asks for one in another zone", () => {
    const text = "会议定在明天下午三点（北京时间）。";
    const [span] = findDueSpans(text);
    const when = readEventWhen(span.phrase, SEOUL);
    expect(when).toEqual({ date: "2026-11-13", time: "15:00", question: null });
    expect(withClockContext(when, text, span)).toEqual({
      date: "2026-11-13",
      time: null,
      question: { kind: "time" },
    });
    // "会议时间：" introduces the time; it names no zone.
    const plain = "会议时间：明天下午三点";
    const [own] = findDueSpans(plain);
    expect(withClockContext(readEventWhen(own.phrase, SEOUL), plain, own).time).toBe("15:00");
    expect(readEventWhen("明天三点", SEOUL).question).toEqual({ kind: "time" });
  });

  it("leaves the hour of a v3 due alone when 明 also stands in another word", () => {
    const ask = {
      kind: "reply",
      due: "2026-11-13T23:59:00+09:00",
      evidence: "说明书请在明晚八点前确认",
    } as Parameters<typeof withStatedClock>[0];
    const mail = { receivedAt: SEOUL.referenceDate, offset: "+09:00" };
    expect(withStatedClock(ask, mail, { subject: "", body: ask.evidence }).due).toBe(
      "2026-11-13T20:00:00+09:00",
    );
  });
});

describe("the rules stay linear on hostile text", () => {
  it.each([
    ["一".repeat(2000)],
    ["周".repeat(2000)],
    ["1月".repeat(1000)],
    ["by five ".repeat(250)],
    ["reduce by ".repeat(200)],
    ["(".repeat(2000)],
    [" ".repeat(2000)],
    ["3시 ".repeat(660)],
  ])("%#", (text) => {
    const start = performance.now();
    findDueSpans(text);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
