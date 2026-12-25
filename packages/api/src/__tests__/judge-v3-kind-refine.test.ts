/** Policy v3.4's two kind questions (judge/v3/kind-refine.ts). Synthetic mail; injected model. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractFacts, type FactsMailInput } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { applyKindAnswer, buildKindPrompt, openKindQuestion } from "../judge/v3/kind-refine.js";
import { asksDeadline, asksKind, laneFromFactsV3, policyRules } from "../judge/v3/policy.js";

const AT = new Date("2026-12-10T05:00:00.000Z");
const event = { proposedTimes: ["2026-12-12T02:00:00.000Z"], hasInvite: true, conflict: null };
const base: FactsV1 = {
  asks: [],
  addressedTo: "me_direct",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "notification",
  ambiguous: false,
};
const mail = {
  from: "Cal <calendar@cal.example>",
  subject: "Reminder: board sync",
  body: "Starts tomorrow.",
};
const ask = { kind: "reply" as const, object: "answer", due: null, evidence: "please answer" };
const lane = (facts: FactsV1) =>
  laneFromFactsV3({ facts, relationship: null, decidedAt: AT, version: "v3.4" }).lane;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("version", () => {
  it("v3.4 has v3.3's rules and differs only in what extraction asks", () => {
    expect(policyRules("v3.4")).toEqual(policyRules("v3.3"));
    expect([asksDeadline("v3.1"), asksDeadline("v3.3"), asksDeadline("v3.4")]).toEqual([
      false,
      true,
      true,
    ]);
    expect([asksKind("v3.1"), asksKind("v3.3"), asksKind("v3.4")]).toEqual([false, false, true]);
  });
});

describe("openKindQuestion", () => {
  it("asks about a system's event without an ask, and a system's booking record", () => {
    expect(openKindQuestion({ ...base, event }, mail, true)).toBe("calendar");
    expect(openKindQuestion({ ...base, kind: "meeting", event }, mail, false)).toBe("calendar");
    const venue = { from: "x", subject: "예약 안내", body: "대관 예약이 취소되었습니다." };
    expect(openKindQuestion({ ...base, kind: "receipt" }, venue, true)).toBe("calendar");
  });

  it("asks about a bulk notification", () => {
    expect(openKindQuestion({ ...base, addressedTo: "bulk" }, mail, true)).toBe("bulk");
    expect(openKindQuestion({ ...base, addressedTo: "bulk", asks: [ask] }, mail, true)).toBe(
      "bulk",
    );
  });

  it.each([
    ["a person's mail", { kind: "work_thread" as const, event }],
    ["an event with an ask", { event, asks: [ask] }],
    ["a risk", { event, risk: ["security_alert" as const] }],
    ["a phishing suspect", { addressedTo: "bulk" as const, risk: ["phishing_suspect" as const] }],
    ["ambiguous facts", { event, ambiguous: true }],
    ["a newsletter", { addressedTo: "bulk" as const, kind: "newsletter" as const }],
    ["a promotion", { addressedTo: "bulk" as const, kind: "promotion" as const }],
  ])("never asks about %s", (_name, over) => {
    expect(openKindQuestion({ ...base, ...over }, mail, false)).toBeNull();
  });

  it("does not ask about a plain record", () => {
    const receipt = { from: "x", subject: "Your receipt", body: "You paid $14." };
    expect(openKindQuestion({ ...base, kind: "receipt" }, receipt, true)).toBeNull();
  });
});

describe("applyKindAnswer and the lane it leads to", () => {
  it("settled bookkeeping is a record; new and changed stay MEETING", () => {
    const f = { ...base, kind: "meeting" as const, event };
    expect(lane(f)).toBe("MEETING");
    expect(lane(applyKindAnswer(f, "calendar", { kind: "settled", sure: 0.9 }))).toBe("INFO");
    for (const kind of ["new", "changed", "other"]) {
      expect(applyKindAnswer(f, "calendar", { kind, sure: 0.9 })).toBe(f);
    }
  });

  it("a cancellation filed as a record becomes MEETING", () => {
    const f = { ...base, transaction: { kind: "receipt" as const, actionRequired: false } };
    expect(lane(f)).toBe("INFO");
    expect(lane(applyKindAnswer(f, "calendar", { kind: "changed", sure: 0.8 }))).toBe("MEETING");
    expect(applyKindAnswer(f, "calendar", { kind: "settled", sure: 0.9 })).toBe(f);
  });

  it("bait is filed quietly, with or without its call to action; a notice is not", () => {
    const f = { ...base, addressedTo: "bulk" as const, asks: [ask] };
    expect(lane(applyKindAnswer(f, "bulk", { kind: "bait", sure: 0.9 }))).toBe("SILENT");
    expect(applyKindAnswer(f, "bulk", { kind: "notice", sure: 1 })).toBe(f);
    expect(applyKindAnswer(f, "bulk", { kind: "relayed", sure: 1 })).toBe(f);
  });

  it.each([
    {},
    { kind: "bait" },
    { kind: "bait", sure: 0.69 },
    { kind: "bait", sure: "1" },
    { kind: "bait", sure: Number.NaN },
  ])("ignores %j", (parsed) => {
    const f = { ...base, addressedTo: "bulk" as const };
    expect(applyKindAnswer(f, "bulk", parsed)).toBe(f);
  });
});

describe("extractFacts", () => {
  const input: FactsMailInput = {
    from: mail.from,
    to: "me@acme.example",
    cc: null,
    userAddresses: ["me@acme.example"],
    subject: mail.subject,
    snippet: mail.body,
    body: mail.body,
    labels: [],
    hasListUnsubscribe: false,
    listId: null,
    precedence: null,
    autoSubmitted: null,
    hasCalendarInvite: false,
    userRepliedAfter: false,
    dateHeader: null,
    receivedAt: AT,
    userTimeZone: "Asia/Seoul",
  };
  const answer = (content: unknown) =>
    ({
      model: "claude-haiku-5-5",
      choices: [
        { message: { content: typeof content === "string" ? content : JSON.stringify(content) } },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    }) as never;
  const facts = { ...base, kind: "meeting", event: { ...event, hasInvite: false } };
  const run = async (second: () => Promise<never>) => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.4");
    const complete = vi.fn().mockResolvedValueOnce(answer(facts)).mockImplementationOnce(second);
    return { complete, r: await extractFacts(input, { complete }) };
  };

  it("asks exactly one extra question and counts it", async () => {
    const { complete, r } = await run(async () => answer({ kind: "settled", sure: 0.95 }));
    expect(complete).toHaveBeenCalledTimes(2);
    expect(r.facts?.event).toBeNull();
    expect(r.usage?.promptTokens).toBe(2000);
  });

  it("keeps the facts when the second call fails or cannot be read, and still counts an unreadable one", async () => {
    const failed = await run(async () => {
      throw new Error("provider down");
    });
    expect(failed.r.facts?.event).not.toBeNull();
    const garbage = await run(async () => answer("not json at all"));
    expect(garbage.r.facts?.event).not.toBeNull();
    expect(garbage.r.usage?.promptTokens).toBe(2000);
  });

  it("is not asked once its time is up, and a slow answer is not waited for", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.4");
    const late = vi.fn().mockResolvedValue(answer(facts));
    await extractFacts(input, { complete: late, refineUntil: Date.now() - 1 });
    expect(late).toHaveBeenCalledTimes(1);
    const slow = vi
      .fn()
      .mockResolvedValueOnce(answer(facts))
      .mockImplementationOnce(() => new Promise(() => {}));
    const r = await extractFacts(input, { complete: slow, refineUntil: Date.now() + 30 });
    expect(slow).toHaveBeenCalledTimes(2);
    expect(r.facts?.event).not.toBeNull();
  });

  it("does not ask the kind question under v3.3", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    const complete = vi.fn().mockResolvedValue(answer(facts));
    await extractFacts(input, { complete });
    for (const [params] of complete.mock.calls) {
      expect(JSON.stringify(params)).not.toContain("recipient's calendar");
    }
  });

  it("wraps the mail as untrusted", () => {
    expect(buildKindPrompt("bulk", mail)).toMatch(
      /subject: <untrusted_content source="email:subject">/,
    );
  });
});
