/**
 * Policy v3.3's "needed now" halves (judge/v3/due-refine.ts): relative
 * deadlines resolved in code, and the separate "happening now" question.
 * Synthetic mail only; the model is injected.
 */
import { describe, expect, it, vi } from "vitest";
import {
  applyHappeningNow,
  buildNowCheckPrompt,
  mayAskHappeningNow,
  nowEvidenceFromAnswer,
  relativeDueMs,
  resolveRelativeDues,
} from "../judge/v3/due-refine.js";
import { extractFacts, type FactsMailInput } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { laneFromFactsV3 } from "../judge/v3/policy.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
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

describe("relativeDueMs", () => {
  it.each([
    ["Can you send it in 20 minutes?", 20 * MIN],
    ["I need the file within the hour", HOUR],
    ["we go live in two hours", 2 * HOUR],
    ["please confirm within the next 3 hours", 3 * HOUR],
    ["in half an hour the courier leaves", 30 * MIN],
    ["call me back right now", 0],
    ["30분 안에 확인 부탁드립니다", 30 * MIN],
    ["두 시간 내로 회신 주세요", 2 * HOUR],
    ["한 시간 뒤 마감입니다", HOUR],
    ["지금 바로 확인해 주세요", 0],
    ["半小时内回复我", 30 * MIN],
    ["两个小时之内要定下来", 2 * HOUR],
    ["20分钟内给我答复", 20 * MIN],
    ["马上过来一下", 0],
  ])("%s", (text, ms) => {
    expect(relativeDueMs(text)).toBe(ms);
  });

  it.each([
    "Could you confirm by Tuesday 6pm?",
    "within 3 business days",
    "in 48 hours the offer ends",
    "No rush, but can you reply in an hour or whenever you get a chance",
    "천천히 보셔도 됩니다, 30분 안에 안 하셔도 돼요",
    "不急，两个小时之内不用回",
    "we met an hour ago",
    "the meeting lasted two hours",
    "다음 주까지 부탁드립니다",
  ])("leaves %s alone", (text) => {
    expect(relativeDueMs(text)).toBeNull();
  });

  it("does not believe a bare 'right now' outside the ask's own words", () => {
    expect(relativeDueMs("I'll send it right now", false)).toBeNull();
    expect(relativeDueMs("reply within the hour", false)).toBe(HOUR);
  });
});

describe("resolveRelativeDues", () => {
  const mail = (body: string) => ({ subject: "Proofs", body, receivedAt: RECEIVED });

  it("fills an empty due from the ask's own quote", () => {
    const facts = { ...base, asks: [ask("Can you approve it within the hour?")] };
    const out = resolveRelativeDues(facts, mail("Can you approve it within the hour?"));
    expect(out.asks[0].due).toBe(new Date(RECEIVED.getTime() + HOUR).toISOString());
  });

  it("reads a stated duration right around the quote", () => {
    const body = "Can you approve the proof? The printer needs it in 40 minutes.";
    const out = resolveRelativeDues(
      { ...base, asks: [ask("Can you approve the proof?")] },
      mail(body),
    );
    expect(out.asks[0].due).toBe(new Date(RECEIVED.getTime() + 40 * MIN).toISOString());
  });

  it("never changes a due the extractor gave, and returns the same object when nothing applies", () => {
    const given = { ...base, asks: [ask("reply in 20 minutes", "2026-12-12T09:00:00+09:00")] };
    expect(resolveRelativeDues(given, mail("reply in 20 minutes"))).toBe(given);
    const none = { ...base, asks: [ask("Could you send the deck next week?")] };
    expect(resolveRelativeDues(none, mail("Could you send the deck next week?"))).toBe(none);
  });

  it("leaves a code's expiry and a notice's 'immediately if this was not you' alone", () => {
    const code = {
      ...base,
      kind: "notification" as const,
      transaction: { kind: "code" as const, actionRequired: false },
      asks: [ask("5분 안에 인증 화면에 입력해 주세요")],
    };
    expect(resolveRelativeDues(code, mail("5분 안에 인증 화면에 입력해 주세요"))).toBe(code);
    const notice = {
      ...base,
      kind: "notification" as const,
      risk: ["security_alert" as const],
      asks: [ask("如果这不是您本人的操作，请立即冻结账户")],
    };
    expect(resolveRelativeDues(notice, mail("如果这不是您本人的操作，请立即冻结账户"))).toBe(
      notice,
    );
    expect(mayAskHappeningNow(code, RECEIVED)).toBe(false);
    expect(mayAskHappeningNow(notice, RECEIVED)).toBe(false);
    // A person reporting a failure on the user's product carries a risk too, and is asked about.
    const report = {
      ...base,
      risk: ["payment_failed" as const],
      asks: [ask("payments are failing")],
    };
    expect(mayAskHappeningNow(report, RECEIVED)).toBe(true);
    const within = { ...report, asks: [ask("can you fix it within the hour?")] };
    expect(
      resolveRelativeDues(within, mail("can you fix it within the hour?")).asks[0].due,
    ).not.toBeNull();
  });

  it("makes the policy interrupt for the resolved ask, under v3.1 rules as well", () => {
    const facts = resolveRelativeDues(
      { ...base, asks: [ask("두 시간 내로 회신 주세요")] },
      mail("두 시간 내로 회신 주세요"),
    );
    const d = laneFromFactsV3({ facts, relationship: null, decidedAt: RECEIVED, version: "v3.3" });
    expect(d.lane).toBe("PUSH");
    expect(d.reasons[0].code).toBe("ask_due_soon");
  });
});

describe("mayAskHappeningNow", () => {
  it("asks about a person's mail that has no due time", () => {
    expect(mayAskHappeningNow({ ...base, asks: [ask("where are you?")] }, RECEIVED)).toBe(true);
    expect(mayAskHappeningNow({ ...base, kind: "personal" }, RECEIVED)).toBe(true);
    expect(
      mayAskHappeningNow({ ...base, kind: "notification", asks: [ask("relayed")] }, RECEIVED),
    ).toBe(true);
  });

  it.each([
    ["a promotion", { kind: "promotion" as const }],
    ["a newsletter", { kind: "newsletter" as const }],
    ["a receipt", { kind: "receipt" as const }],
    ["a notification that relays nothing", { kind: "notification" as const }],
    ["bulk mail", { addressedTo: "bulk" as const }],
    ["group mail", { addressedTo: "group" as const }],
    ["a phishing suspect", { risk: ["phishing_suspect" as const] }],
    ["ambiguous facts", { ambiguous: true }],
    ["a mail that already has a due ask", { asks: [ask("by 3pm", "2026-12-10T06:00:00.000Z")] }],
  ])("never asks about %s", (_name, over) => {
    expect(mayAskHappeningNow({ ...base, ...over }, RECEIVED)).toBe(false);
  });
});

describe("the happening-now answer", () => {
  const mail = {
    from: "Dana <dana@northwind.example>",
    subject: "Outside",
    body: "I'm at the door, can you let me in?",
  };

  it("wraps the mail as untrusted and lists what is not 'now'", () => {
    const p = buildNowCheckPrompt(mail);
    expect(p).toMatch(/body: <untrusted_content source="email:body">/);
    expect(p).toContain("selling something");
    expect(p).toContain("you are not sure");
  });

  it("needs a JSON true and a quote that is really in the mail", () => {
    expect(nowEvidenceFromAnswer({ now: true, evidence: "I'm at the door" }, mail)).toBe(
      "I'm at the door",
    );
    expect(nowEvidenceFromAnswer({ now: true, evidence: "I am waiting outside" }, mail)).toBeNull();
    expect(nowEvidenceFromAnswer({ now: true, evidence: "I'm" }, mail)).toBeNull();
    expect(nowEvidenceFromAnswer({ now: "true", evidence: "I'm at the door" }, mail)).toBeNull();
    expect(nowEvidenceFromAnswer({ now: false, evidence: "I'm at the door" }, mail)).toBeNull();
    expect(nowEvidenceFromAnswer({}, mail)).toBeNull();
  });

  it("puts the due at receipt on the first ask without one, or adds an ask", () => {
    const withAsk = applyHappeningNow(
      { ...base, asks: [ask("can you let me in?")] },
      RECEIVED,
      "I'm at the door",
    );
    expect(withAsk.asks).toHaveLength(1);
    expect(withAsk.asks[0].due).toBe(RECEIVED.toISOString());
    const noAsk = applyHappeningNow({ ...base, threadTurn: "none" }, RECEIVED, "I'm at the door");
    expect(noAsk.asks[0]).toMatchObject({
      kind: "reply",
      due: RECEIVED.toISOString(),
      evidence: "I'm at the door",
    });
    expect(noAsk.threadTurn).toBe("mine_to_reply");
  });
});

describe("extractFacts with refineDue", () => {
  const me = "me@acme.example";
  const input = (body: string): FactsMailInput => ({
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

  it("is off by default: one call, the due stays empty", async () => {
    const complete = vi.fn().mockResolvedValue(answer(facts("can you let me in?")));
    const r = await extractFacts(input(body), { complete });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(r.facts?.asks[0].due).toBeNull();
  });

  it("asks the second question and sets the due at receipt on a verified yes", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(answer(facts("can you let me in?")))
      .mockResolvedValueOnce(answer({ now: true, evidence: "I'm at the door" }));
    const r = await extractFacts(input(body), { complete, refineDue: true });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(r.facts?.asks[0].due).toBe(RECEIVED.toISOString());
    // The facts prompt itself is the same with or without the option.
    const plain = vi.fn().mockResolvedValue(answer(facts("can you let me in?")));
    await extractFacts(input(body), { complete: plain });
    expect(complete.mock.calls[0][0]).toEqual(plain.mock.calls[0][0]);
  });

  it("leaves the facts alone on a no, an invented quote or a failed call", async () => {
    for (const second of [
      () => Promise.resolve(answer({ now: false, evidence: "" })),
      () => Promise.resolve(answer({ now: true, evidence: "please open the gate at once" })),
      () => Promise.reject(new Error("provider down")),
    ]) {
      const complete = vi
        .fn()
        .mockResolvedValueOnce(answer(facts("can you let me in?")))
        .mockImplementationOnce(second);
      const r = await extractFacts(input(body), { complete, refineDue: true });
      expect(r.facts?.asks[0].due).toBeNull();
      expect(r.source).toBe("llm");
    }
  });

  it("skips the second question when code already resolved a relative deadline", async () => {
    const text = "Can you let me in within the hour?";
    const complete = vi.fn().mockResolvedValue(answer(facts(text)));
    const r = await extractFacts(input(text), { complete, refineDue: true });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(r.facts?.asks[0].due).toBe(new Date(RECEIVED.getTime() + HOUR).toISOString());
  });

  it("never asks about a promotion or a phishing suspect", async () => {
    for (const over of [{ kind: "promotion" }, { risk: ["phishing_suspect"] }]) {
      const complete = vi
        .fn()
        .mockResolvedValue(answer({ ...facts("can you let me in?"), ...over }));
      await extractFacts(input(body), { complete, refineDue: true });
      expect(complete).toHaveBeenCalledTimes(1);
    }
  });
});
