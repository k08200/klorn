/** Policy v3.7: a due whose quote names a clock time gets that hour. Synthetic mail. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { dueAtStatedClock } from "../judge/v3/due-clock.js";
import { extractFacts, type FactsMailInput } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { laneFromFactsV3, POLICY_VERSION, policyRules } from "../judge/v3/policy.js";
import { NEW_SENDER } from "../judge/v3/relationship.js";

// Thursday 10:00 in Seoul.
const RECEIVED = new Date("2026-12-10T10:00:00+09:00");
const TODAY = "2026-12-10T23:59:00+09:00";
const TOMORROW = "2026-12-11T23:59:00+09:00";
const at = (quote: string, due = TODAY, received = RECEIVED) =>
  dueAtStatedClock(due, quote, received);

afterEach(() => vi.unstubAllEnvs());

describe("the hour the quote names", () => {
  it.each([
    ["The signed copy has to reach our legal team by 5pm today", TODAY, "2026-12-10T17:00"],
    ["please upload the PDF by 8pm tonight", TODAY, "2026-12-10T20:00"],
    ["the consent is due today by 5:30 pm.", TODAY, "2026-12-10T17:30"],
    ["we need it before 17:00", TODAY, "2026-12-10T17:00"],
    ["can you send it by 3pm tomorrow?", TOMORROW, "2026-12-11T15:00"],
    ["오늘 오후 3시까지 회신 부탁드립니다", TODAY, "2026-12-10T15:00"],
    ["금일 18시까지 회신 바랍니다", TODAY, "2026-12-10T18:00"],
    ["내일 오전 11시까지 보내 주세요", TOMORROW, "2026-12-11T11:00"],
    ["请务必在今天 16 点前回复", TODAY, "2026-12-10T16:00"],
    ["稿子今晚十一点付印，想请您在这之前看一下", TODAY, "2026-12-10T23:00"],
    ["請在明天下午三點半之前回覆", TOMORROW, "2026-12-11T15:30"],
    ["今天下午5:30前确认", TODAY, "2026-12-10T17:30"],
  ])("%s", (quote, due, expected) => {
    expect(at(quote, due)).toBe(`${expected}:00+09:00`);
  });

  it("keeps the offset the due came in", () => {
    const received = new Date("2026-12-10T09:00:00-05:00");
    expect(at("by 5pm today", "2026-12-10T23:59:00-05:00", received)).toBe(
      "2026-12-10T17:00:00-05:00",
    );
  });
});

describe("a due left as it is", () => {
  it.each([
    ["no clock", "please reply by the end of today"],
    ["the clock is the meeting's", "I need the deck by today for the 3pm meeting"],
    ["the day's end is the deadline", "send it by end of day, the call is at 3pm today"],
    ["two clocks", "could we push today's 4pm review to 5:30pm?"],
    ["two clocks (zh)", "今天下午五点那个电话，能不能往后挪到六点半？"],
    ["a shorter deadline beside it", "I'm holding it until 5pm today, reply within the hour"],
    ["another zone", "please sign by 5pm PST today"],
    ["another zone (zh)", "请在北京时间今天下午5点前回复"],
    ["morning or afternoon unsaid", "be ready by 2:30 today"],
    ["morning or afternoon unsaid (ko)", "8시까지 부탁드립니다"],
    ["morning or afternoon unsaid (zh)", "今天五点前回复"],
    ["a duration, not a clock (zh)", "请在今天三小时内回复"],
    ["midnight", "請於今晚十二點前完成"],
    ["another day's clock", "by 5pm tomorrow"],
    ["passed before the mail came", "you should have sent it by 9am today"],
  ])("%s", (_, quote) => {
    expect(at(quote)).toBe(TODAY);
  });

  it("an hour the model did read is never replaced", () => {
    const read = "2026-12-10T15:00:00+09:00";
    expect(at("by 5pm today", read)).toBe(read);
  });

  it("an invalid receipt time", () => {
    expect(at("by 5pm today", TODAY, new Date(Number.NaN))).toBe(TODAY);
  });
});

describe("in the extractor", () => {
  const quote = "has to reach our legal team by 5pm today";
  const facts: FactsV1 = {
    asks: [{ kind: "provide", object: "signed copy", due: TODAY, evidence: quote }],
    addressedTo: "me_direct",
    threadTurn: "mine_to_reply",
    event: null,
    transaction: null,
    risk: [],
    kind: "work_thread",
    ambiguous: false,
  };
  const input: FactsMailInput = {
    from: "Dana Whitfield <dana@example.com>",
    to: "Jiwoo Han <jiwoo@example.org>",
    cc: null,
    subject: "Signed copy",
    body: `Hi Jiwoo, the signed copy ${quote}. Can you send it?`,
    receivedAt: RECEIVED,
    dateHeader: null,
    userAddresses: ["jiwoo@example.org"],
    userTimeZone: "Asia/Seoul",
    labels: [],
    senderAuthenticated: true,
  } as never;
  const run = async (version: string) => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", version);
    const complete = vi.fn().mockResolvedValue({
      model: "m",
      choices: [{ message: { content: JSON.stringify(facts) } }],
      usage: { prompt_tokens: 10, completion_tokens: 10 },
    } as never);
    const r = await extractFacts(input, { complete });
    return { facts: r.facts as FactsV1, calls: complete.mock.calls.length };
  };

  it("v3.7 reads it, v3.6 does not, and neither the lane nor the calls change", async () => {
    const [before, after] = [await run("v3.6"), await run("v3.7")];
    expect(before.facts.asks[0].due).toBe(TODAY);
    expect(after.facts.asks[0].due).toBe("2026-12-10T17:00:00+09:00");
    expect(after.calls).toBe(before.calls);
    const lane = (f: FactsV1) =>
      laneFromFactsV3({
        facts: f,
        relationship: NEW_SENDER,
        senderAuthenticated: true,
        decidedAt: RECEIVED,
        version: "v3.7",
      }).lane;
    expect([lane(before.facts), lane(after.facts)]).toEqual(["PUSH", "PUSH"]);
  });

  it("is opt-in, with v3.6's rules", () => {
    expect(policyRules("v3.7")).toEqual(policyRules("v3.6"));
    expect(POLICY_VERSION).toBe("v3.1");
  });
});
