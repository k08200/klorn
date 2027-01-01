/** The parts of a cheaper chat question that are code only: plan, passages, check. */
import { describe, expect, it } from "vitest";
import { figuresOf, unfounded } from "../agentcore/chat-check.js";
import { chatMaterial, STORED_MAIL } from "../agentcore/chat-material.js";
import { passagesOf, wordTests } from "../agentcore/chat-passages.js";
import { plainPlan, readPlan } from "../agentcore/chat-plan.js";

const day = (n: number) => `2027-01-${String(12 + n).padStart(2, "0")}`;

describe("plainPlan", () => {
  it.each([
    ["what's on today?", "calendar", "en", "2027-01-12"],
    ["내일 일정 알려줘", "calendar", "ko", "2027-01-13"],
    ["오늘 회의 있어?", "calendar", "ko", "2027-01-12"],
    ["我明天有什么安排？", "calendar", "zh", "2027-01-13"],
    ["who is waiting for me", "waiting_for_me", "en", null],
    ["답장해야 할 메일 뭐야?", "waiting_for_me", "ko", null],
  ])("knows %s without a model", (question, kind, language, after) => {
    expect(plainPlan(question, day)).toMatchObject({ kind, language, after, thinking: false });
  });

  it.each([
    "what's on today that I can skip?",
    "오늘 일정 중에 중요한 거 뭐야?",
    "민수가 오늘 뭐래?",
    "who is waiting for me at the airport",
    "오늘 일정 취소해줘",
  ])("leaves %s to a model", (question) => expect(plainPlan(question, day)).toBeNull());
});

describe("readPlan", () => {
  it("holds the model's answer to the shape, and rules nothing out by silence", () => {
    expect(readPlan("x")).toBeNull();
    const plan = readPlan({
      kind: "count",
      words: [["invoice", "invoice", "a", 5], "청구서", []],
      people: "Kim",
      after: "2027-13-40",
      asks: ["pay", "steal"],
      language: "ja",
    });
    expect(plan).toMatchObject({
      kind: "other",
      words: [["invoice"], ["청구서"]],
      people: [],
      after: null,
      asks: ["pay"],
      thinking: true,
      prepares: true,
      language: null,
    });
  });
});

describe("passagesOf", () => {
  const long = [
    ...Array.from({ length: 50 }, (_, i) => `Filler line ${i} with words.`),
    "보증금은 1,500만원이고",
    "2월 1일까지 보내주세요.",
    ...Array.from({ length: 50 }, (_, i) => `More filler ${i} with words.`),
  ].join("\n");

  it("gives the line with the word, the date beside it, and says that there is more", () => {
    const { quotes, more } = passagesOf(long, wordTests([["deposit", "보증금"]]), 300);
    expect(quotes.join("\n--\n")).toContain("보증금은 1,500만원이고\n2월 1일까지 보내주세요.");
    expect(more).toBe(true);
    for (const quote of quotes) expect(long).toContain(quote);
  });

  it("gives a short mail whole", () =>
    expect(passagesOf("Hi.\nSee you.", [], 300)).toEqual({
      quotes: ["Hi.\nSee you."],
      more: false,
    }));
});

describe("chatMaterial with stored mail", () => {
  it("shows passages, what is known, and how many mails fit", () => {
    const text = chatMaterial(
      [
        {
          name: STORED_MAIL,
          args: { words: [["invoice"]] },
          result: JSON.stringify({
            total: 1,
            emails: [
              {
                id: "m1",
                from: "Kim",
                subject: "Invoice",
                date: "2027-01-02",
                quotes: ["Pay 5."],
                more: true,
                asks: [{ kind: "pay" }],
              },
              { id: "m2", from: "Lee", subject: "Other", snippet: "line" },
            ],
          }),
        },
      ],
      "q",
    );
    const lines = (text ?? "")
      .split("\n")
      .filter((l) => l.includes("{"))
      .map((l) => JSON.parse(l.slice(l.indexOf("{"), l.lastIndexOf("}") + 1)));
    expect(lines[0]).toMatchObject({
      id: "m1",
      quotes: ["Pay 5."],
      more: true,
      asks: [{ kind: "pay" }],
    });
    expect(lines[0].notRead).toBeUndefined();
    expect(lines[1]).toMatchObject({ id: "m2", notRead: true });
    expect(lines[2].search).toMatchObject({ found: 1 });
  });
});

describe("the figures of an answer", () => {
  it.each([
    ["1월 15일 오후 3시까지 120만원입니다 [S1].", "Pay 1,200,000 KRW by Jan 15, 3 PM"],
    ["Due January 15 at 15:00.", "2027-01-15T15:00:00+09:00"],
    ["1月15日下午3点半", "15 Jan, 3:30 pm"],
    ["It costs $1,240.50.", "total: 1240.50 USD"],
    ["You have 3 mails about 2027.", "nothing"],
    ["3/4 회의", "April 3 meeting"],
    ["14:00 – 15:30", "오후 2시 ~ 3시 30분"],
    ["3.5억원", "350,000,000원"],
  ])("finds %s", (reply, basis) => expect(unfounded(reply, basis)).toEqual([]));

  it.each([
    ["Due January 16.", "Jan 15", 1],
    ["오후 4시입니다", "15:00", 1],
    ["USD 1,250", "USD 1,240", 1],
    ["합계 240만원", "120만원, 120만원", 1],
  ])("misses in %s what is not there", (reply, basis, n) =>
    expect(unfounded(reply, basis)).toHaveLength(n));

  it("does not take a day for an amount", () =>
    expect([...figuresOf("1월 15일 120명").amounts]).toEqual([120]));
});
