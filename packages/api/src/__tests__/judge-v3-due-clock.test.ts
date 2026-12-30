/** The hour of a deadline: read from the sender's words, or not claimed. Synthetic mail. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { dueCertainty, mailClock, withStatedClock, wordsStateHour } from "../judge/v3/due-clock.js";
import { extractFacts, type FactsMailInput } from "../judge/v3/facts-extractor.js";
import { type FactAsk, type FactsV1, parseFactsV1 } from "../judge/v3/facts-schema.js";
import { judgePlaygroundFacts } from "../judge/v3/playground-facts.js";
import { POLICY_VERSION, policyRules } from "../judge/v3/policy.js";

// Thursday 10:20 in Seoul.
const RECEIVED = new Date("2026-12-10T10:20:00+09:00");
const CLOCK = mailClock(RECEIVED, "2026-12-10T10:20:00+09:00");
if (!CLOCK) throw new Error("no clock");
const TODAY = "2026-12-10T23:59:00+09:00";
const TOMORROW = "2026-12-11T23:59:00+09:00";
/** 400 minutes after receipt: a time nobody wrote. */
const ESTIMATE = "2026-12-10T08:00:00.000Z";

const ask = (evidence: string, due: string, over: Partial<FactAsk> = {}): FactAsk => ({
  kind: "provide",
  object: "it",
  due,
  evidence,
  ...over,
});
const text = (body: string, subject = "Hello") => ({ subject, body });
const fixed = (evidence: string, due = TODAY, body = evidence) =>
  withStatedClock(ask(evidence, due), CLOCK, text(body)).due;
const fromMinutes = (quote: string, body = quote) =>
  withStatedClock(ask("please send it", ESTIMATE, { dueQuote: quote }), CLOCK, text(body));
const iso = (local: string) => `${local}:00+09:00`;

afterEach(() => vi.unstubAllEnvs());

describe("a day-end default takes the hour the words state", () => {
  it.each([
    ["The signed copy has to reach our legal team by 5pm today", TODAY, "2026-12-10T17:00"],
    ["please upload the PDF by 8pm tonight", TODAY, "2026-12-10T20:00"],
    ["the consent is due today by 5:30 p.m.", TODAY, "2026-12-10T17:30"],
    ["we need it before 17:00", TODAY, "2026-12-10T17:00"],
    ["be ready by 2:30 today", TODAY, "2026-12-10T14:30"],
    ["sign off by 2pm today to keep our slot on Friday", TODAY, "2026-12-10T14:00"],
    ["the cut-off is 6pm Seoul time today", TODAY, "2026-12-10T18:00"],
    ["can you send it by 3pm tomorrow?", TOMORROW, "2026-12-11T15:00"],
    ["오늘 오후 3시까지 회신 부탁드립니다", TODAY, "2026-12-10T15:00"],
    ["금일 18시까지 회신 바랍니다", TODAY, "2026-12-10T18:00"],
    ["오늘 저녁 7시 반까지 부탁드려요", TODAY, "2026-12-10T19:30"],
    ["내일 오전 11시 전에만 주시면 됩니다", TOMORROW, "2026-12-11T11:00"],
    ["请务必在今天 16 点前回复", TODAY, "2026-12-10T16:00"],
    ["稿子今晚十一点付印，想请您在这之前看一下", TODAY, "2026-12-10T23:00"],
    ["請在明天下午三點半之前回覆", TOMORROW, "2026-12-11T15:30"],
    ["今天下午5:30前确认", TODAY, "2026-12-10T17:30"],
    ["今天五点前回复", TODAY, "2026-12-10T17:00"],
  ])("%s", (quote, due, expected) => {
    expect(fixed(quote, due)).toBe(iso(expected));
  });

  it.each([
    ["no clock", "please reply by the end of today"],
    ["the clock is the meeting's", "I need the deck by today for the 3pm meeting"],
    ["the day's end is the deadline", "send it by end of day, the call is at 3pm today"],
    ["two clocks", "could we push today's 4pm review to 5:30pm?"],
    ["two clocks (zh)", "今天下午五点那个电话，能不能往后挪到六点半？"],
    ["a shorter deadline beside it", "I'm holding it until 5pm today, reply within the hour"],
    ["another zone", "please sign by 5pm PST today"],
    ["another zone (zh)", "请在北京时间今天下午5点前回复"],
    ["another zone (ko)", "뉴욕 시간 오늘 오후 5시까지 부탁드립니다"],
    ["morning or evening, both possible", "오늘 11시 전에 7시까지"],
    ["a duration, not a clock (zh)", "请在今天三小时内回复"],
    ["midnight", "請於今晚十二點前完成"],
    ["another day's clock", "by 5pm tomorrow"],
    ["passed before the mail came", "you should have sent it by 9am today"],
  ])("left as it is: %s", (_, quote) => {
    expect(fixed(quote)).toBe(TODAY);
  });

  it("reads the whole mail for another zone, not only the quote", () => {
    const quote = "请务必在今天 16 点前回复";
    expect(fixed(quote, TODAY, `今天下午 16:00（北京时间）截单。${quote}`)).toBe(TODAY);
  });

  it("never changes an hour the model read itself", () => {
    expect(fixed("by 5pm today", iso("2026-12-10T15:00"))).toBe(iso("2026-12-10T15:00"));
  });

  it("8 o'clock today, already past eight in the morning, is the evening", () => {
    expect(fixed("8시까지 부탁드립니다")).toBe(iso("2026-12-10T20:00"));
    // Tomorrow it can be either.
    expect(fixed("내일 8시까지 부탁드립니다", TOMORROW)).toBe(TOMORROW);
  });
});

describe("a minutes answer takes the hour the words state", () => {
  it.each([
    ["before 5 pm today", "2026-12-10T17:00"],
    ["他们今晚八点排版，八点之后就动不了了。", "2026-12-10T20:00"],
    ["only until 10am tomorrow", "2026-12-11T10:00"],
    ["저녁 7시까지 알려 달래요", "2026-12-10T19:00"],
  ])("%s", (quote, expected) => {
    expect(fromMinutes(quote).due).toBe(iso(expected));
  });

  it.each([
    "within the hour",
    "提案会两点开始的，王总都在会议室坐着了。",
    "I've moved today's 4pm review to 5:30pm",
    "by 5pm on Monday",
  ])("no stated deadline hour: %s", (quote) => {
    expect(fromMinutes(quote).due).toBe(ESTIMATE);
  });
});

describe("what may be shown", () => {
  const shown = (a: FactAsk, body = a.dueQuote ?? a.evidence, subject = "Hello") =>
    dueCertainty(a, CLOCK, text(body, subject));
  const at5 = iso("2026-12-10T17:00");

  it("the hour, when the sender wrote it", () => {
    expect(shown(ask("by 5pm today", at5))).toBe("time");
    expect(shown(ask("please send it", at5, { dueQuote: "before 5 pm today" }))).toBe("time");
    // Another sentence, or the subject, states it.
    expect(shown(ask("send me the file", at5), "Can you send me the file? I need it by 5pm.")).toBe(
      "time",
    );
    expect(shown(ask("send me the file", at5), "Please send me the file.", "File by 5pm")).toBe(
      "time",
    );
  });

  it("only the day, when the words give no hour or another one", () => {
    expect(shown(ask("please reply today", TODAY))).toBe("day");
    expect(shown(ask("by 5pm today", iso("2026-12-10T16:00")))).toBe("day");
    expect(shown(ask("push today's 4pm review to 5:30pm?", TODAY))).toBe("day");
  });

  it("nothing for an estimate, a passed due, another zone, or a meeting's hour", () => {
    expect(shown(ask("send it", ESTIMATE, { dueQuote: "within the hour" }))).toBe("none");
    expect(shown(ask("right now please", iso("2026-12-10T10:20")))).toBe("none");
    expect(shown(ask("by 5pm PST today", at5))).toBe("none");
    expect(shown(ask("could we talk at 5pm today?", at5, { kind: "attend" }))).toBe("none");
    expect(shown(ask("come by 5pm today", at5, { kind: "attend" }))).toBe("time");
  });

  it("nothing from a mail quoted below the reply", () => {
    const body = "Thanks!\n\nOn Thu, 10 Dec 2026 at 09:02, Dana wrote:\n> send it by 5pm today";
    expect(shown(ask("send it by 5pm today", at5), body)).toBe("none");
  });
});

const factsOf = (a: Partial<FactAsk>): FactsV1 => ({
  asks: [{ ...ask("the signed copy has to reach our legal team", TODAY), ...a }],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [],
  kind: "work_thread",
  ambiguous: false,
});
const model = (...answers: unknown[]) => {
  const complete = vi.fn();
  for (const a of answers) {
    complete.mockResolvedValueOnce({
      model: "m",
      choices: [{ message: { content: JSON.stringify(a) } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 },
    });
  }
  return complete;
};

describe("in the extractor", () => {
  const body = "Hi, the signed copy has to reach our legal team before 5 pm today. Thanks";
  const input = {
    from: "Dana Whitfield <dana@example.com>",
    to: "Jiwoo Han <jiwoo@example.org>",
    cc: null,
    subject: "Signed copy",
    body,
    snippet: body,
    receivedAt: RECEIVED,
    dateHeader: null,
    userAddresses: ["jiwoo@example.org"],
    userTimeZone: "Asia/Seoul",
    labels: [],
    senderAuthenticated: true,
  } as unknown as FactsMailInput;
  const run = async (complete: ReturnType<typeof model>, over: Partial<FactsMailInput> = {}) =>
    (await extractFacts({ ...input, ...over }, { complete })).facts?.asks[0];

  it("corrects wrong minutes and keeps the words they came from", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.7");
    const minutes = { minutes: 30, evidence: "before 5 pm today" };
    const got = await run(model(factsOf({ due: null }), minutes));
    expect(got).toMatchObject({ due: iso("2026-12-10T17:00"), dueQuote: "before 5 pm today" });
  });

  it("corrects a day-end default from v3.7 on, and nothing before", async () => {
    const quote = "has to reach our legal team before 5 pm today";
    for (const [version, due] of [
      ["v3.6", TODAY],
      ["v3.7", iso("2026-12-10T17:00")],
    ]) {
      vi.stubEnv("JUDGE_V3_POLICY_VERSION", version);
      expect((await run(model(factsOf({ evidence: quote }))))?.due).toBe(due);
    }
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.6");
    const minutes = { minutes: 30, evidence: "before 5 pm today" };
    const got = await run(model(factsOf({ due: null }), minutes));
    expect(got?.due).toBe("2026-12-10T01:50:00.000Z");
  });

  it("is opt-in, with v3.6's rules", () => {
    expect(policyRules("v3.7")).toEqual(policyRules("v3.6"));
    expect(POLICY_VERSION).toBe("v3.1");
  });

  it("does not take a UTC Date header for the hour a person means", async () => {
    const quote = "has to reach our legal team before 5 pm today";
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.7");
    const utc = { dateHeader: "Thu, 10 Dec 2026 01:20:00 +0000" };
    const due = "2026-12-10T23:59:00+00:00";
    expect((await run(model(factsOf({ evidence: quote, due })), utc))?.due).toBe(due);
  });

  it("takes dueQuote from code only, and keeps it when stored facts are read", async () => {
    const quote = "has to reach our legal team before 5 pm today";
    const got = await run(model(factsOf({ evidence: quote, dueQuote: "made up" })));
    expect(got).not.toHaveProperty("dueQuote");
    const stored = parseFactsV1(factsOf({ dueQuote: "before 5 pm today" })).facts;
    expect(stored?.asks[0].dueQuote).toBe("before 5 pm today");
  });
});

describe("in the playground", () => {
  const sort = async (body: string, ...given: unknown[]) => {
    const version = given.find((g) => typeof g === "string") ?? "v3.7";
    const answers = given.filter((g) => typeof g !== "string");
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", version as string);
    const { verdict } = await judgePlaygroundFacts(
      { from: "dana@example.com", subject: "Signed copy", body, timeZone: "Asia/Seoul" },
      { complete: model(...answers), now: RECEIVED, deadlineQuestion: true },
    );
    return verdict;
  };
  const start = "Hi, the signed copy has to reach our legal team";

  it("shows the hour the sender wrote, not the minutes", async () => {
    const v = await sort(`${start}. I need it before 5 pm today.`, factsOf({ due: null }), {
      minutes: 30,
      evidence: "I need it before 5 pm today",
    });
    expect(v?.tier).toBe("PUSH");
    expect(v?.reasons[0].params.due).toBe(iso("2026-12-10T17:00"));
    expect(v?.reasons[0].evidence).toBe("I need it before 5 pm today");
  });

  it("shows the sender's words and no time for an estimate", async () => {
    const v = await sort(`${start}. Please send it within the hour.`, factsOf({ due: null }), {
      minutes: 60,
      evidence: "Please send it within the hour",
    });
    expect(v?.tier).toBe("PUSH");
    expect(v?.reasons[0].evidence).toBe("Please send it within the hour");
    expect(v?.reasons[0].params).toEqual({ askKind: "provide" });
  });

  it("shows only the day for a day-end default", async () => {
    const evidence = "has to reach our legal team today";
    const v = await sort(`${start} today.`, factsOf({ evidence }));
    expect(v?.reasons[0].params).toEqual({
      askKind: "provide",
      dueDay: "2026-12-10",
      dueToday: true,
    });
  });

  it("keeps showing what it did before v3.7", async () => {
    const evidence = "has to reach our legal team today";
    const v = await sort(`${start} today.`, factsOf({ evidence }), "v3.6");
    expect(v?.reasons[0].params).toEqual({ askKind: "provide", due: TODAY });
  });
});

describe("wordsStateHour: stored words against a stored due", () => {
  const states = (words: string, local: string, phrase = false) =>
    wordsStateHour(words, new Date(`${local}:00+09:00`), "Asia/Seoul", { phrase });

  it("only when the words give that very hour for the deadline", () => {
    expect(states("by 5pm today", "2026-12-10T17:00")).toBe(true);
    expect(states("请在今天下午五点前回复", "2026-12-10T17:00")).toBe(true);
    expect(states("오늘 2시까지", "2026-12-10T14:00")).toBe(true);
    expect(states("내일 8시까지", "2026-12-10T08:00")).toBe(false);
    expect(states("내일 8시까지", "2026-12-10T20:00")).toBe(false);
    expect(states("by 5pm today", "2026-12-10T23:59")).toBe(false);
    expect(states("by 5pm PST", "2026-12-10T17:00")).toBe(false);
    expect(states("the deck for the 3pm meeting", "2026-12-10T15:00")).toBe(false);
    expect(wordsStateHour("by 5pm", new Date(Number.NaN), "Asia/Seoul")).toBe(false);
  });

  it("a stored deadline phrase needs no deadline word", () => {
    expect(states("오전 10시", "2026-12-10T10:00", true)).toBe(true);
    expect(states("오전 10시", "2026-12-10T10:00")).toBe(false);
    expect(states("금요일", "2026-12-10T23:59", true)).toBe(false);
  });

  it("reads the hour in the user's own zone", () => {
    const due = new Date("2026-12-10T22:00:00Z");
    expect(wordsStateHour("by 5pm", due, "America/New_York")).toBe(true);
    expect(wordsStateHour("by 5pm", due, "Asia/Seoul")).toBe(false);
  });
});
