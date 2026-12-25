/**
 * Policy v3.3's deadline question (judge/v3/due-refine.ts): the model reads the
 * clock, code checks the quote and the number. Synthetic mail only; the model
 * is injected.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { clockWordFits, localMinuteOfDay } from "../judge/v3/clock-word.js";
import {
  applyDeadline,
  asksSomeoneElse,
  buildDeadlineCheckPrompt,
  deadlineFromAnswer,
  deadlineHaystack,
  deadlineQuestionFor,
  plainDurationMinutes,
  stripQuotedReply,
} from "../judge/v3/due-refine.js";
import { evidenceStatesTimeWider, verifyFactsEvidence } from "../judge/v3/evidence.js";
import { extractFacts, type FactsMailInput } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { laneFromFactsV3 } from "../judge/v3/policy.js";

const MIN = 60_000;
const RECEIVED = new Date("2026-12-10T05:00:00.000Z");

const base: FactsV1 = {
  asks: [],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [],
  kind: "work_thread",
  ambiguous: false,
};
const ask = (evidence: string, due: string | null = null) => ({
  kind: "reply" as const,
  object: "answer",
  due,
  evidence,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("stripQuotedReply", () => {
  it.each([
    [
      "Thanks, got it.\n\nOn Tue, 8 Dec 2026 at 10:02, Dana <dana@northwind.example> wrote:\n> I need it within the hour!",
      "Thanks, got it.",
    ],
    [
      "No rush on my side.\n\n-----Original Message-----\nFrom: Dana\nReply right now please",
      "No rush on my side.",
    ],
    [
      "확인했습니다.\n\n보낸 사람: 김민서 <minseo@dalbit.example>\n보낸 날짜: 2026년 12월 9일\n지금 바로 회신 부탁드립니다",
      "확인했습니다.",
    ],
    [
      "收到，谢谢。\n\n发件人：陈立 <li@chen.example>\n发送时间：2026年12月9日\n请在半小时内回复",
      "收到，谢谢。",
    ],
    ["Fine by me.\n> can you confirm in 20 minutes?\n> thanks", "Fine by me."],
    [
      "Thanks, got it.\n\nOn Tue, 8 Dec 2026 at 10:02, Dana Whitfield\n<dana@northwind.example> wrote:\n\nreply within the hour",
      "Thanks, got it.",
    ],
    [
      "Passt, danke.\n\nAm 08.12.2026 um 10:02 schrieb Dana Weiß <dana@northwind.example>:\nBitte sofort antworten",
      "Passt, danke.",
    ],
    [
      "Passt, danke.\n\nAm Di., 8. Dez. 2026 um 10:02 Uhr schrieb Dana Weiß\n<dana@northwind.example>:\nBitte sofort antworten",
      "Passt, danke.",
    ],
    [
      "Passt, danke.\n\nVon: Dana Weiß <dana@northwind.example>\nGesendet: Dienstag, 8. Dezember 2026 10:02\nAn: Alex\nBetreff: Angebot\n\nBitte sofort antworten",
      "Passt, danke.",
    ],
    ["Passt.\n\n-----Ursprüngliche Nachricht-----\nBitte sofort antworten", "Passt."],
    [
      "Works for me.\n\nFrom: Dana <dana@northwind.example>\nTo: Alex\nSubject: Quote\nDate: Tue, 8 Dec 2026\n\nreply right now",
      "Works for me.",
    ],
  ])("keeps only what the sender wrote now", (body, own) => {
    expect(stripQuotedReply(body)).toBe(own);
  });

  it("keeps a relayed message whose own label reads like a header", () => {
    const relay =
      '판매자님, 구매자가 메시지를 보냈습니다.\n\n보낸 사람: 구매자 sky***\n주문: 자개 손거울\n\n"지금 공방 앞에 와 있는데 불이 꺼져 있어요."';
    expect(stripQuotedReply(relay)).toContain("지금 공방 앞에 와 있는데");
    const header =
      "네, 확인했습니다.\n\n보낸 사람: 김민서\n보낸 날짜: 2026년 12월 9일\n제목: 견적\n지금 바로 회신 부탁드립니다";
    expect(stripQuotedReply(header)).toBe("네, 확인했습니다.");
  });

  it.each([
    "New message from your website\n\nFrom: Kim Taylor\nSubject: Gate is locked\n\nI'm at the gate, can you open it?",
    "New enquiry\nFrom: Kim Taylor\nEmail: kim@example.com\nDate: 2026-12-10\nSubject: Gate\nMessage: I'm at the gate, can you open it?",
    "새 문의가 도착했습니다\n보낸 사람: 김민서\n제목: 문 앞\n내용: 지금 문 앞이에요",
    "Neue Anfrage\nVon: Dana Weiß\nBetreff: Tür\n\nIch stehe vor der Tür",
  ])("keeps a whole contact form", (form) => {
    expect(stripQuotedReply(form)).toBe(form);
  });

  it.each([
    "New booking request\n\nFrom: Kim Taylor\nSubject: Table for six\nDate: 12 December\n\nWe are outside, can you open up?",
    "새 예약 문의\n\n보낸 사람: 김민서\n날짜: 2026년 12월 12일\n제목: 단체 예약\n\n지금 문 앞이에요",
    "新预约\n\n发件人：陈立\n日期：12月12日\n主题：包间\n\n我现在在门口",
  ])("keeps a form whose Date: line is the booking's, not a sent time", (form) => {
    expect(stripQuotedReply(form)).toBe(form);
  });

  it.each([
    "On 8 December we agreed on the price.\nCan you send it today?",
    "On 8 Dec the customer wrote:\nthe gate is locked, can you open it now?",
    "On 8 Dec we had the same outage. It is back.\nThe customer just wrote:\nnobody can pay",
    "Am 8. Dezember schrieb der Kunde:\ndie Tür ist zu",
  ])("keeps prose that starts like an attribution", (prose) => {
    expect(stripQuotedReply(prose)).toBe(prose);
  });

  it("keeps a reply written below or between marked quotes", () => {
    const at = "On Tue, 8 Dec 2026 at 10:02, Dana <dana@northwind.example> wrote:";
    expect(stripQuotedReply(`${at}\n> is it open?\n\nNo, I'm locked out right now.`)).toBe(
      "No, I'm locked out right now.",
    );
    expect(stripQuotedReply(`Hi,\n\n${at}\n\n> first?\nYes.\n> second?\nNo.`)).toBe(
      "Hi,\n\nYes.\nNo.",
    );
  });

  it("leaves a mail without a quoted reply alone", () => {
    expect(stripQuotedReply("I'm at the door.\nCan you let me in?")).toBe(
      "I'm at the door.\nCan you let me in?",
    );
  });
});

describe("plainDurationMinutes: digits only", () => {
  it.each([
    ["Can you send it in 20 minutes?", 20],
    ["please confirm within the next 3 hours", 180],
    ["30분 안에 확인 부탁드립니다", 30],
    ["2시간 내로 회신 주세요", 120],
    ["20分钟内给我答复", 20],
    ["2小时之内要定下来", 120],
  ])("%s", (quote, minutes) => {
    expect(plainDurationMinutes(quote)).toBe(minutes);
  });

  it.each(
    [
      "二十四小时内",
      "이십사 시간 안에",
      "四十分钟",
      "사십오분",
      "within the hour",
      "by 6pm today",
    ].slice(0, 6),
  )("does not read %s (spelled-out numbers and clock times are the model's)", (quote) => {
    expect(plainDurationMinutes(quote)).toBeNull();
  });
});

describe("deadlineFromAnswer", () => {
  const mail = {
    subject: "Outside",
    body: "I'm at the door, can you let me in? I have the samples.\n\nOn Mon Dana wrote:\n> reply within the hour or we cancel",
  };
  const hay = deadlineHaystack(mail);

  it("accepts a number inside a day with a quote from what the sender wrote now", () => {
    expect(deadlineFromAnswer({ minutes: 0, evidence: "I'm at the door" }, hay)).toEqual({
      minutes: 0,
      evidence: "I'm at the door",
    });
  });

  it.each([
    ["a quote that is not in the mail", { minutes: 0, evidence: "I am waiting outside the gate" }],
    ["a quote too short to mean anything", { minutes: 0, evidence: "I'm" }],
    ["a quote cut inside a word", { minutes: 0, evidence: "at the doo" }],
    [
      "a quote that only exists in the quoted reply",
      { minutes: 60, evidence: "reply within the hour" },
    ],
    ["null", { minutes: null, evidence: "" }],
    ["a string number", { minutes: "0", evidence: "I'm at the door" }],
    ["more than a day", { minutes: 1441, evidence: "I'm at the door" }],
    ["a negative number", { minutes: -5, evidence: "I'm at the door" }],
    ["NaN", { minutes: Number.NaN, evidence: "I'm at the door" }],
    ["nothing", {}],
  ])("rejects %s", (_name, parsed) => {
    expect(deadlineFromAnswer(parsed, hay)).toBeNull();
  });

  it("lets a plain digit duration in the quote overrule the model's arithmetic", () => {
    const h = deadlineHaystack({
      subject: "Proofs",
      body: "Can you approve it in 20 minutes? The printer is waiting.",
    });
    expect(
      deadlineFromAnswer({ minutes: 200, evidence: "Can you approve it in 20 minutes?" }, h)
        ?.minutes,
    ).toBe(20);
    // A spelled-out long number is not misread by code: the model's value stands, bounded by a day.
    const z = deadlineHaystack({ subject: "合同", body: "请在二十四小时内确认合同条款。" });
    expect(
      deadlineFromAnswer({ minutes: 1440, evidence: "请在二十四小时内确认合同条款" }, z)?.minutes,
    ).toBe(1440);
  });
});

const mayAskDeadline = (f: FactsV1, at: Date, senderAuthenticated: boolean | null | undefined) =>
  deadlineQuestionFor(f, at, { senderAuthenticated, spam: false }) === "deadline";

describe("deadlineQuestionFor", () => {
  it("asks nothing whose answer cannot change the lane", () => {
    const open = { senderAuthenticated: null, spam: false };
    const at = (h: number) => new Date(RECEIVED.getTime() + h * 60 * MIN).toISOString();
    const f = (over: Partial<FactsV1>) => ({ ...base, ...over });
    // Spam never interrupts; an ask due next week leaves no empty due to fill.
    expect(deadlineQuestionFor(base, RECEIVED, { ...open, spam: true })).toBeNull();
    const later = f({ asks: [ask("by next Friday", at(24 * 8))] });
    expect(deadlineQuestionFor(later, RECEIVED, open)).toBeNull();
    // Due soon: settled for a direct mail, still "whose ask?" for a copied user.
    const soon = f({ asks: [ask("by 6pm", at(4))] });
    expect(deadlineQuestionFor(soon, RECEIVED, open)).toBeNull();
    expect(deadlineQuestionFor({ ...soon, addressedTo: "me_cc" }, RECEIVED, open)).toBe(
      "whose_ask",
    );
    expect(deadlineQuestionFor(f({ addressedTo: "group" }), RECEIVED, open)).toBeNull();
  });

  it("asks about a person's mail that has no due time", () => {
    expect(mayAskDeadline({ ...base, asks: [ask("where are you?")] }, RECEIVED, null)).toBe(true);
    expect(mayAskDeadline({ ...base, kind: "personal" }, RECEIVED, true)).toBe(true);
    expect(
      mayAskDeadline(
        { ...base, kind: "notification", asks: [ask("relayed words")] },
        RECEIVED,
        null,
      ),
    ).toBe(true);
    // A courier at the door carries a shipping transaction and is still a person waiting.
    expect(
      mayAskDeadline(
        {
          ...base,
          transaction: { kind: "shipping", actionRequired: false },
          asks: [ask("기다리는 중입니다")],
        },
        RECEIVED,
        null,
      ),
    ).toBe(true);
    // A person reporting a failure on the user's product carries a risk too.
    expect(
      mayAskDeadline(
        { ...base, risk: ["payment_failed"], asks: [ask("payments are failing")] },
        RECEIVED,
        null,
      ),
    ).toBe(true);
  });

  it("never asks when the mail failed DMARC; no verdict is not a failure", () => {
    const f = { ...base, asks: [ask("where are you?")] };
    expect(mayAskDeadline(f, RECEIVED, false)).toBe(false);
    expect(mayAskDeadline(f, RECEIVED, null)).toBe(true);
    expect(mayAskDeadline(f, RECEIVED, undefined)).toBe(true);
  });

  it.each([
    ["a promotion", { kind: "promotion" as const }],
    ["a newsletter", { kind: "newsletter" as const }],
    ["a receipt", { kind: "receipt" as const }],
    ["a notification that relays nothing", { kind: "notification" as const }],
    [
      "a code",
      {
        kind: "notification" as const,
        transaction: { kind: "code" as const, actionRequired: false },
        asks: [ask("5분 안에 입력")],
      },
    ],
    [
      "a machine's security notice",
      {
        kind: "notification" as const,
        risk: ["security_alert" as const],
        asks: [ask("请立即冻结账户")],
      },
    ],
    ["bulk mail", { addressedTo: "bulk" as const }],
    ["group mail", { addressedTo: "group" as const }],
    ["a phishing suspect", { risk: ["phishing_suspect" as const] }],
    ["ambiguous facts", { ambiguous: true }],
    ["a mail that already has a due ask", { asks: [ask("by 3pm", "2026-12-10T06:00:00.000Z")] }],
  ])("never asks about %s", (_name, over) => {
    expect(mayAskDeadline({ ...base, ...over }, RECEIVED, null)).toBe(false);
  });
});

describe("the prompt and applying the answer", () => {
  it("wraps the mail as untrusted, shows the received time, hides the quoted reply and lists what is not a deadline", () => {
    const p = buildDeadlineCheckPrompt({
      from: "Dana <dana@northwind.example>",
      subject: "Re: proofs",
      body: "Thanks!\n\nOn Mon Dana wrote:\n> reply within the hour",
      receivedLocal: "2026-12-10T14:00:00+09:00",
    });
    expect(p).toMatch(/body: <untrusted_content source="email:body">/);
    expect(p).toContain("Received: 2026-12-10T14:00:00+09:00");
    expect(p).not.toContain("reply within the hour\n");
    expect(p).not.toContain("> reply within the hour");
    for (const phrase of [
      "NOT needed now",
      "what the sender will do",
      "a rule or policy",
      "something other than now",
      "for someone else",
      "you are not sure",
    ]) {
      expect(p).toContain(phrase);
    }
  });

  it("puts the due on the first ask without one, or adds an ask; never changes a given due", () => {
    const withAsk = applyDeadline({ ...base, asks: [ask("can you let me in?")] }, RECEIVED, {
      minutes: 20,
      evidence: "in 20 minutes",
    });
    expect(withAsk.asks[0].due).toBe(new Date(RECEIVED.getTime() + 20 * MIN).toISOString());
    const noAsk = applyDeadline({ ...base, threadTurn: "none" }, RECEIVED, {
      minutes: 0,
      evidence: "I'm at the door",
    });
    expect(noAsk.asks[0]).toMatchObject({
      kind: "reply",
      due: RECEIVED.toISOString(),
      evidence: "I'm at the door",
    });
    const given = { ...base, asks: [ask("by Friday", "2026-12-12T09:00:00+09:00")] };
    expect(applyDeadline(given, RECEIVED, { minutes: 0, evidence: "x" })).toBe(given);
  });

  it("makes the policy interrupt through the existing due rule", () => {
    const facts = applyDeadline({ ...base, asks: [ask("can you let me in?")] }, RECEIVED, {
      minutes: 0,
      evidence: "I'm at the door",
    });
    const d = laneFromFactsV3({ facts, relationship: null, decidedAt: RECEIVED, version: "v3.3" });
    expect(d.lane).toBe("PUSH");
    expect(d.reasons[0].code).toBe("ask_due_soon");
  });
});

describe("policy v3.3 and a failed DMARC check", () => {
  const relayed = {
    ...base,
    kind: "notification" as const,
    asks: [ask("reply today", new Date(RECEIVED.getTime() + 60 * MIN).toISOString())],
  };
  const decide = (auth: boolean | null) =>
    laneFromFactsV3({
      facts: relayed,
      relationship: null,
      decidedAt: RECEIVED,
      version: "v3.3",
      automatedSender: true,
      senderAuthenticated: auth,
    }).lane;

  it("a relayed ask from an automated address never interrupts after a DMARC failure", () => {
    expect(decide(false)).not.toBe("PUSH");
    expect(decide(true)).toBe("PUSH");
    expect(decide(null)).toBe("PUSH");
  });
});

describe("extractFacts and the deadline question", () => {
  const me = "me@acme.example";
  const input = (body: string, over: Partial<FactsMailInput> = {}): FactsMailInput => ({
    from: "Dana Whitfield <dana@northwind.example>",
    to: me,
    cc: null,
    userAddresses: [me],
    subject: "Outside",
    snippet: body.slice(0, 200),
    body,
    labels: ["INBOX"],
    hasListUnsubscribe: false,
    listId: null,
    precedence: null,
    autoSubmitted: null,
    hasCalendarInvite: false,
    userRepliedAfter: false,
    dateHeader: null,
    receivedAt: RECEIVED,
    userTimeZone: "Asia/Seoul",
    ...over,
  });
  const answer = (content: unknown) =>
    ({
      model: "claude-haiku-5-5",
      choices: [{ message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    }) as never;
  const facts = (evidence: string) => ({
    ...base,
    asks: [{ kind: "reply", object: "let in", due: null, evidence }],
  });
  const body = "I'm at the door, can you let me in?";
  const yes = answer({ minutes: 0, evidence: "I'm at the door" });

  it("is off under the default policy version: one call, the due stays empty", async () => {
    const complete = vi.fn().mockResolvedValue(answer(facts("can you let me in?")));
    const r = await extractFacts(input(body), { complete });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(r.facts?.asks[0].due).toBeNull();
  });

  it("runs for every caller once JUDGE_V3_POLICY_VERSION selects v3.3, with no option passed", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    const complete = vi
      .fn()
      .mockResolvedValueOnce(answer(facts("can you let me in?")))
      .mockResolvedValueOnce(yes);
    const r = await extractFacts(input(body), { complete });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(r.facts?.asks[0].due).toBe(RECEIVED.toISOString());
  });

  it("an explicit refineDue: false wins over the selected version (a caller that fixes the version itself)", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    const complete = vi.fn().mockResolvedValue(answer(facts("can you let me in?")));
    await extractFacts(input(body), { complete, refineDue: false });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("sets the due on a verified answer, counts both calls in usage, and leaves the facts prompt identical", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(answer(facts("can you let me in?")))
      .mockResolvedValueOnce(yes);
    const r = await extractFacts(input(body), { complete, refineDue: true });
    expect(r.facts?.asks[0].due).toBe(RECEIVED.toISOString());
    expect(r.usage?.promptTokens).toBe(2000);
    expect(r.usage?.completionTokens).toBe(200);
    const plain = vi.fn().mockResolvedValue(answer(facts("can you let me in?")));
    const one = await extractFacts(input(body), { complete: plain });
    expect(complete.mock.calls[0][0]).toEqual(plain.mock.calls[0][0]);
    expect(r.usage?.costUsd).toBeCloseTo((one.usage?.costUsd ?? 0) * 2, 10);
  });

  it("passes the caller's priority and request limits to the second call too", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(answer(facts("can you let me in?")))
      .mockResolvedValueOnce(yes);
    const request = { maxRetries: 0 };
    await extractFacts(input(body), {
      complete,
      refineDue: true,
      priority: "foreground",
      request,
      userId: "u1",
      noWait: true,
    });
    expect(complete.mock.calls[1][1]).toMatchObject({
      priority: "foreground",
      request,
      userId: "u1",
      noWait: true,
    });
  });

  it("keeps the facts already paid for when the second call fails, is refused by the budget or the pacer is busy", async () => {
    for (const name of [
      "Error",
      "PacerBusyError",
      "DailyCostCapExceededError",
      "UserRateLimitedError",
    ]) {
      const err = new Error("stop");
      err.name = name;
      const complete = vi
        .fn()
        .mockResolvedValueOnce(answer(facts("can you let me in?")))
        .mockRejectedValueOnce(err);
      const r = await extractFacts(input(body), { complete, refineDue: true });
      expect(r.source, name).toBe("llm");
      expect(r.facts?.asks[0].due, name).toBeNull();
      expect(complete, name).toHaveBeenCalledTimes(2);
    }
  });

  it("leaves the facts alone on null, an invented quote or a quote from the quoted reply", async () => {
    const quoted = `${body}\n\nOn Mon Dana wrote:\n> reply within the hour or we cancel`;
    for (const second of [
      { minutes: null, evidence: "" },
      { minutes: 0, evidence: "please open the gate at once" },
      { minutes: 60, evidence: "reply within the hour" },
    ]) {
      const complete = vi
        .fn()
        .mockResolvedValueOnce(answer(facts("can you let me in?")))
        .mockResolvedValueOnce(answer(second));
      const r = await extractFacts(input(quoted), { complete, refineDue: true });
      expect(r.facts?.asks[0].due).toBeNull();
    }
  });

  it("never asks after a DMARC failure, about a promotion or about a phishing suspect", async () => {
    const cases: Array<[Partial<FactsMailInput>, Record<string, unknown>]> = [
      [{ senderAuthenticated: false }, {}],
      [{}, { kind: "promotion" }],
      [{}, { risk: ["phishing_suspect"] }],
    ];
    for (const [over, factOver] of cases) {
      const complete = vi
        .fn()
        .mockResolvedValue(answer({ ...facts("can you let me in?"), ...factOver }));
      await extractFacts(input(body, over), { complete, refineDue: true });
      expect(complete).toHaveBeenCalledTimes(1);
    }
  });

  it("counts a second answer that is not JSON, or empty, as paid", async () => {
    const message = (content: string) => ({
      model: "claude-haiku-5-5",
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    });
    for (const content of ["Sorry, I cannot say.", "null", ""]) {
      const complete = vi
        .fn()
        .mockResolvedValueOnce(answer(facts("can you let me in?")))
        .mockResolvedValueOnce(message(content));
      const r = await extractFacts(input(body), { complete, refineDue: true });
      expect(r.facts?.asks[0].due, content).toBeNull();
      expect(r.usage?.promptTokens, content).toBe(2000);
    }
  });

  it("returns the paid facts when the second answer is late, and does not start it past the limit", async () => {
    vi.useFakeTimers({ now: RECEIVED });
    try {
      const complete = vi
        .fn()
        .mockResolvedValueOnce(answer(facts("can you let me in?")))
        .mockReturnValueOnce(new Promise(() => {}));
      const refineUntil = Date.now() + 5000;
      const pending = extractFacts(input(body), { complete, refineDue: true, refineUntil });
      await vi.advanceTimersByTimeAsync(5000);
      const r = await pending;
      expect(r.source).toBe("llm");
      expect(r.facts?.asks[0].due).toBeNull();
      expect(complete).toHaveBeenCalledTimes(2);

      const late = vi.fn().mockResolvedValue(answer(facts("can you let me in?")));
      await extractFacts(input(body), { complete: late, refineDue: true, refineUntil });
      expect(late).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("the user is only copied", () => {
    const text = "Devon, the certificate expires tonight. Please rotate it right now.";
    const copied = { to: "Devon Park <devon@acme.example>", cc: `Jiwoo Han <${me}>` };
    const run = async (first: Record<string, unknown>, second: unknown) => {
      const complete = vi
        .fn()
        .mockResolvedValueOnce(answer({ ...facts("Please rotate it right now"), ...first }))
        .mockResolvedValueOnce(answer(second));
      const r = await extractFacts(input(text, copied), { complete, refineDue: true });
      const lane = laneFromFactsV3({
        facts: r.facts as FactsV1,
        relationship: null,
        asksSomeoneElse: r.signals.asksSomeoneElse,
        decidedAt: RECEIVED,
        version: "v3.3",
      }).lane;
      return { r, lane, complete };
    };
    const now = { minutes: 0, evidence: "rotate it right now" };
    const dueNow = {
      asks: [
        {
          kind: "reply",
          object: "rotate",
          due: RECEIVED.toISOString(),
          evidence: "rotate it right now",
        },
      ],
    };

    it("someone else asked by name does not interrupt, whichever call found the due time", async () => {
      for (const first of [{}, dueNow]) {
        const { r, lane, complete } = await run(first, {
          ...now,
          asked: "Devon",
          asked_is_cc: false,
        });
        expect(complete).toHaveBeenCalledTimes(2);
        expect(r.signals.asksSomeoneElse).toBe(true);
        expect(lane).toBe("QUEUE");
      }
    });

    it("nobody named, an invented name or the user's own name still interrupts", async () => {
      const answers = [null, "Morgan", "Jiwoo", "me", 7].map((asked) => ({
        asked,
        asked_is_cc: false as unknown,
      }));
      answers.push({ asked: "Devon", asked_is_cc: true }, { asked: "Devon", asked_is_cc: null });
      for (const whose of answers) {
        const { r, lane } = await run({}, { ...now, ...whose });
        expect(r.signals.asksSomeoneElse, JSON.stringify(whose)).toBeUndefined();
        expect(lane, JSON.stringify(whose)).toBe("PUSH");
      }
    });

    it("tells the model who is copied; a direct mail's question does not change", async () => {
      const { complete } = await run({}, { ...now, asked: null, asked_is_cc: false });
      const prompt = complete.mock.calls[1][0].messages[1].content as string;
      expect(prompt).toContain("asked_is_cc");
      expect(prompt).toContain(`Jiwoo Han <${me}>`);
      const direct = buildDeadlineCheckPrompt({
        from: "a",
        subject: "b",
        body: "c",
        receivedLocal: "d",
      });
      expect(direct).not.toContain("asked_is_cc");
      expect(direct.startsWith("How many minutes after")).toBe(true);
    });
  });
});

describe("asksSomeoneElse", () => {
  it.each([
    ["긴급 (민수 씨 확인)", "민수 씨, 지금 바로 보내 주세요.", "민수"],
    ["URGENT — Mark, sign it", "Mark, within the next hour", "Mark"],
  ])("finds the name in %s", (subject, body, asked) => {
    const hay = deadlineHaystack({ subject, body });
    expect(asksSomeoneElse({ asked, asked_is_cc: false }, hay, ["jiwoo"])).toBe(true);
  });

  const veto = (asked: string, own: string[], to?: string) =>
    asksSomeoneElse(
      { asked, asked_is_cc: false },
      deadlineHaystack({ subject: "x", body: `${asked}, please do it now.` }),
      own,
      to,
    );

  it.each([
    ["민수", ["minsu"]],
    ["민수님", ["Min-soo Kim minsoo.kim"]],
    ["김민수 님", ["minsu.kim"]],
    ["민수님", ["김민수"]],
    ["지우 씨", ["jiwoo"]],
    ["하은", ["haeun"]],
    ["Minsu", ["김민수"]],
    ["李雷", ["lei.li"]],
    ["李雷", ["李雷 lilei"]],
    ["Lei", ["李雷"]],
  ])("the user's own name in any script is not someone else: %s for %j", (asked, own) => {
    expect(veto(asked, own)).toBe(false);
  });

  it.each([
    "team",
    "Platform team",
    "all",
    "everyone",
    "whoever",
    "on-call",
    "팀",
    "개발팀",
    "여러분",
    "담당자님",
    "大家",
    "运维团队",
    "值班同事们",
  ])("a group or nobody is not a name: %s", (asked) => {
    expect(veto(asked, ["jiwoo"])).toBe(false);
  });

  it("a name in characters is someone else's only when the addressee carries it", () => {
    expect(veto("李雷", ["jiwoo"])).toBe(false);
    expect(veto("李雷", ["jiwoo"], "李雷 <lei.li@acme.example>")).toBe(true);
    expect(veto("王芳", ["李雷"])).toBe(true);
  });
});

const NOON = { receivedLocal: "2026-12-10T13:00:00+08:00" };

describe("policy v3.5 reads more time words and names", () => {
  const zh = { subject: "发票", body: "能不能下班前重开一张给我？今晚十一点付印，谢谢。" };

  it("keeps a due whose quote says tonight, before leaving work or a clock time", () => {
    for (const quote of [
      "能不能下班前重开一张给我",
      "今晚十一点付印",
      "半小时内回复我",
      "퇴근 전에 부탁드려요",
    ]) {
      expect(evidenceStatesTimeWider(quote), quote).toBe(true);
    }
    expect(evidenceStatesTimeWider("请重新开一张发票")).toBe(false);
    const f = { ...base, asks: [ask("能不能下班前重开一张给我", "2026-12-10T10:00:00.000Z")] };
    const hay = deadlineHaystack(zh);
    expect(verifyFactsEvidence(f, hay).facts.asks[0]?.due).toBeNull();
    expect(verifyFactsEvidence(f, hay, evidenceStatesTimeWider).facts.asks[0]?.due).not.toBeNull();
  });

  it("accepts a three-character clock as the deadline's quote, only when it is one and in the mail", () => {
    const hay = deadlineHaystack(zh);
    const answer = { minutes: 300, evidence: "下班前" };
    expect(deadlineFromAnswer(answer, hay)).toBeNull();
    expect(deadlineFromAnswer(answer, hay, NOON)?.minutes).toBe(300);
    expect(deadlineFromAnswer({ minutes: 5, evidence: "下班前" }, hay, NOON)).toBeNull();
    expect(deadlineFromAnswer({ minutes: 300, evidence: "明早" }, hay, NOON)).toBeNull();
    expect(deadlineFromAnswer({ minutes: 300, evidence: "谢谢" }, hay, NOON)).toBeNull();
  });

  it.each([
    // word, minutes that fit after 13:00, minutes that do not
    ["下班前", 300, 5],
    ["퇴근 전", 270, 900],
    ["今晚", 420, 60],
    ["今晚八点", 420, 300],
    ["八点", 420, 60],
    ["오후 6시", 300, 60],
    ["明早九点", 1200, 480],
    ["明早", 1200, 300],
    ["三点半", 150, 30],
    ["十二点", 660, 100],
    ["지금 바로", 0, 120],
    ["马上", 10, 300],
  ])("the word %s means %i minutes after 13:00, not %i", (word, fits, not) => {
    expect(clockWordFits(word, fits, 13 * 60)).toBe(true);
    expect(clockWordFits(word, not, 13 * 60)).toBe(false);
  });

  it("refuses a lone word that names no time of its own, and a clock without a local time", () => {
    for (const word of ["today", "Friday", "오늘", "바로", "今天", "周五", "soon"]) {
      for (const minutes of [0, 5, 300]) {
        expect(clockWordFits(word, minutes, 13 * 60), word).toBe(false);
      }
    }
    expect(clockWordFits("下班前", 300, localMinuteOfDay("2026-12-10T04:00:00Z"))).toBe(false);
    expect(localMinuteOfDay(NOON.receivedLocal)).toBe(13 * 60);
  });

  it("accepts a quote of several sentences, each of them word for word in the mail", () => {
    const hay = deadlineHaystack({
      subject: "漏水",
      body: "天花板一直在滴水。\n\n物业敲门没有人。水表还在转。\n要您同意才能开门关总阀。",
    });
    const read = (evidence: string, wider = true) =>
      deadlineFromAnswer({ minutes: 0, evidence }, hay, wider ? NOON : undefined)?.minutes;
    for (const quote of [
      "天花板一直在滴水。物业敲门没有人。",
      "天花板一直在滴水。要您同意才能开门关总阀。",
      "天花板一直在滴水 ... 要您同意才能开门关总阀",
    ]) {
      expect(read(quote), quote).toBe(0);
      expect(read(quote, false), quote).toBeUndefined();
    }
    // One invented or altered sentence, or only scraps, and the quote is refused.
    for (const quote of ["天花板一直在滴水。请马上过来。", "滴水。没有人。", "。。。", "…"]) {
      expect(read(quote), quote).toBeUndefined();
    }
    const en = deadlineHaystack({
      subject: "x",
      body: "We are at the gate.\nIt is shut. The driver leaves soon. Can you open it?",
    });
    const quote = "We are at the gate. Can you open it?";
    expect(deadlineFromAnswer({ minutes: 0, evidence: quote }, en, NOON)?.minutes).toBe(0);
    const cut = "We are at the gate. an you open it?";
    expect(deadlineFromAnswer({ minutes: 0, evidence: cut }, en, NOON)).toBeNull();
    // The same sentences in another order, or from far apart, are not one quote.
    const turned = "Can you open it? We are at the gate.";
    expect(deadlineFromAnswer({ minutes: 0, evidence: turned }, en, NOON)).toBeNull();
    const far = deadlineHaystack({
      subject: "x",
      body: `We are at the gate. ${"Nothing to see here at all. ".repeat(8)}Can you open it?`,
    });
    expect(deadlineFromAnswer({ minutes: 0, evidence: quote }, far, NOON)).toBeNull();
  });

  it.each([
    ["小鹿", ["alex"], "xiaolu@acme.example", true],
    ["阿敏", ["jiwoo"], "amin@acme.example", true],
    ["阿凯", ["owner"], "kai@acme.example", true],
    ["罗启明", ["alex"], "qm.luo@acme.example", true],
    ["可欣", ["alex"], "kexin.tang@acme.example", true],
    ["王经理", ["alex"], "Wang Fang <fang.wang@acme.example>", true],
    // Could be the user's own name, or nothing shows whose it is.
    ["李雷", ["lei.li"], "lin@acme.example", false],
    ["阿敏", ["amin"], "min@acme.example", false],
    ["陈立", ["Alex Chen alex"], "xiaolu@acme.example", false],
    ["小鹿", ["alex"], "service@acme.example", false],
    // A shared first letter is not a name; an older romanisation is not read.
    ["陈静", ["alex"], "Charlie Jones <charlie.jones@acme.example>", false],
    ["小伟", ["jiwoo"], "wendy@acme.example", false],
    ["采潔", ["alex"], "tsaichieh@acme.example", false],
  ] as const)("%s, user %j, To %s: someone else is %s", (asked, own, to, expected) => {
    const hay = deadlineHaystack({ subject: "x", body: `${asked}，请今晚给我。` });
    const parsed = { asked, asked_is_cc: false };
    expect(asksSomeoneElse(parsed, hay, own, to, true)).toBe(expected);
    expect(asksSomeoneElse(parsed, hay, own, to)).toBe(false);
  });
});
