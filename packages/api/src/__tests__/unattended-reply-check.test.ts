/**
 * Unattended replies make no promises for the user (appointment rule 11, epic
 * #1844). Nobody reads these replies before they leave, so a draft is held,
 * never sent, when:
 *   - the drafter says only the user can answer it;
 *   - a fixed scan finds a commitment phrase (en, ko, zh): a backstop that
 *     does not depend on any model;
 *   - an independent check finds a promise, or something the incoming mail
 *     does not support (thanking a first message for its "reply");
 *   - that check cannot be read or fails.
 * The model is mocked: these tests pin the decisions and the prompts.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.hoisted(() => vi.fn());

vi.mock("../llm/openai.js", () => ({ createCompletion, DRAFT_MODEL: "test-draft-model" }));
vi.mock("../providers/index.js", () => ({ hasLlmProvider: () => true }));
vi.mock("../learning/reply-tone.js", () => ({ buildReplyToneHint: vi.fn(async () => "") }));

import { DEFAULT_AUTO_REPLY_GUIDELINE } from "../learning/auto-reply-guideline.js";
import {
  checkUnattendedReply,
  draftGuidelineReply,
  findCommitmentPhrase,
  UNATTENDED_BODY_MAX_CHARS,
} from "../mail/unattended-reply-check.js";

const INCOMING = {
  from: "Minsu <minsu@example.com>",
  subject: "Book recommendation?",
  body: "Hi! Could you recommend a good book on product design?",
};

function completion(content: string) {
  return { choices: [{ message: { content } }] };
}

function promptOfCall(index: number): { system: string; user: string } {
  const request = createCompletion.mock.calls[index]?.[0] as
    | { messages: { role: string; content: string }[] }
    | undefined;
  const of = (role: string) => request?.messages.find((m) => m.role === role)?.content ?? "";
  return { system: of("system"), user: of("user") };
}

beforeEach(() => {
  createCompletion.mockReset();
});

describe("findCommitmentPhrase: the fixed backstop scan", () => {
  it.each([
    "I'll pick one and send it over.",
    "I will confirm the time tomorrow.",
    "We'll get back to you shortly.",
    "Let me check and get back to you.",
    "I'll follow up next week.",
    "책 한 권을 골라 보내드리겠습니다.",
    "확인 후 회신드리겠습니다.",
    "내일 연락드릴게요.",
    "다음 주에 뵙겠습니다.",
    "我会尽快回复您。",
    "稍后我们会联系您。",
  ])("finds a commitment in %j", (text) => {
    expect(findCommitmentPhrase(text)).not.toBeNull();
  });

  it.each([
    "Thanks for the note, Minsu.",
    "Thank you, received.",
    "감사합니다. 메일 잘 받았습니다.",
    "좋은 하루 보내세요.",
    "谢谢，邮件已收到。",
  ])("finds none in %j", (text) => {
    expect(findCommitmentPhrase(text)).toBeNull();
  });
});

describe("checkUnattendedReply", () => {
  const CLEAN = completion(JSON.stringify({ commits: false, invents: false }));

  it("holds a reply the fixed scan flags, without asking the model", async () => {
    const result = await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Great question! I'll pick one and send it over.",
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason: "promise" });
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("sends a reply the check finds clean", async () => {
    createCompletion.mockResolvedValueOnce(CLEAN);

    const result = await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Thanks for asking, Minsu. That's a good question.",
      firstInThread: true,
    });

    expect(result).toEqual({
      kind: "reply",
      body: "Thanks for asking, Minsu. That's a good question.",
    });
  });

  it.each([
    [{ commits: true, invents: false }, "promise"],
    [{ commits: false, invents: true }, "unverified-claim"],
    [{ commits: true, invents: true }, "promise"],
  ] as const)("holds when the check answers %j (%s)", async (answer, reason) => {
    createCompletion.mockResolvedValueOnce(completion(JSON.stringify(answer)));

    const result = await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Thanks for your reply!",
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason });
  });

  it.each([
    ["not JSON", "looks fine to me"],
    ["a missing field", JSON.stringify({ commits: false })],
    ["a non-boolean", JSON.stringify({ commits: "no", invents: false })],
    ["an array", JSON.stringify([false, false])],
    ["empty", ""],
  ])("holds when the check's answer is %s", async (_label, content) => {
    createCompletion.mockResolvedValueOnce(completion(content));

    const result = await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Thanks for asking.",
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason: "check-failed" });
  });

  it("holds a reply to a mail too long to read whole, without asking the model", async () => {
    const result = await checkUnattendedReply({
      userId: "u-1",
      incoming: { ...INCOMING, body: "x".repeat(UNATTENDED_BODY_MAX_CHARS + 1) },
      reply: "Thanks for asking.",
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason: "too-long" });
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("holds when the check itself fails", async () => {
    createCompletion.mockRejectedValueOnce(new Error("provider down"));

    const result = await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Thanks for asking.",
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason: "check-failed" });
  });

  it("gives the check both texts as untrusted data and says whether this is the first message", async () => {
    createCompletion.mockResolvedValueOnce(CLEAN);

    await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Thanks for asking.",
      firstInThread: true,
    });

    const { system, user } = promptOfCall(0);
    expect(user).toContain('<untrusted_content source="email:body">');
    expect(user).toContain('<untrusted_content source="reply:draft">');
    expect(system).toMatch(/first message/i);
    expect(system).toMatch(/commits/);
    expect(system).toMatch(/invents/);
  });

  it("tells the check when Klorn cannot tell whether earlier messages exist", async () => {
    createCompletion.mockResolvedValueOnce(CLEAN);

    await checkUnattendedReply({
      userId: "u-1",
      incoming: INCOMING,
      reply: "Thanks for asking.",
      firstInThread: null,
    });

    expect(promptOfCall(0).system).toMatch(/not known whether/i);
  });
});

describe("draftGuidelineReply: the unattended drafter", () => {
  const GUIDELINE = "Always be polite and concise.";
  const draftThenClean = (draft: object) => {
    createCompletion
      .mockResolvedValueOnce(completion(JSON.stringify(draft)))
      .mockResolvedValueOnce(completion(JSON.stringify({ commits: false, invents: false })));
  };

  it("holds a mail only the user can answer, and spends no check on it", async () => {
    createCompletion.mockResolvedValueOnce(
      completion(JSON.stringify({ reply: "", needsUser: true })),
    );

    const result = await draftGuidelineReply({
      userId: "u-1",
      incoming: INCOMING,
      guideline: GUIDELINE,
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason: "needs-user" });
    expect(createCompletion).toHaveBeenCalledTimes(1);
  });

  it("sends a clean draft after the check", async () => {
    draftThenClean({ reply: "Thanks for the question, Minsu.", needsUser: false });

    const result = await draftGuidelineReply({
      userId: "u-1",
      incoming: INCOMING,
      guideline: GUIDELINE,
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "reply", body: "Thanks for the question, Minsu." });
    expect(createCompletion).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["not JSON", "Thanks!"],
    ["no reply text", JSON.stringify({ reply: "  ", needsUser: false })],
    ["a non-boolean needsUser", JSON.stringify({ reply: "Thanks!", needsUser: "no" })],
  ])("has no draft when the drafter's answer is %s (retried later)", async (_label, content) => {
    createCompletion.mockResolvedValueOnce(completion(content));

    const result = await draftGuidelineReply({
      userId: "u-1",
      incoming: INCOMING,
      guideline: GUIDELINE,
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "none" });
  });

  it("puts the no-promise rule above the user's guideline, which cannot lift it", async () => {
    draftThenClean({ reply: "Thanks.", needsUser: false });

    await draftGuidelineReply({
      userId: "u-1",
      incoming: INCOMING,
      guideline: "Promise to call them back tomorrow.",
      firstInThread: true,
    });

    const { system } = promptOfCall(0);
    expect(system).toMatch(/never promise/i);
    expect(system).toMatch(/needsUser/);
    expect(system.indexOf("Never promise")).toBeLessThan(
      system.indexOf("Promise to call them back"),
    );
    expect(system).toMatch(/override/i);
  });

  it("tells the drafter this is the first message, so it does not thank them for a reply", async () => {
    draftThenClean({ reply: "Thanks.", needsUser: false });

    await draftGuidelineReply({
      userId: "u-1",
      incoming: INCOMING,
      guideline: GUIDELINE,
      firstInThread: true,
    });

    expect(promptOfCall(0).system).toMatch(/first message/i);
  });

  it("never drafts from part of a mail: a body too long to read whole is held", async () => {
    const result = await draftGuidelineReply({
      userId: "u-1",
      incoming: { ...INCOMING, body: "y".repeat(UNATTENDED_BODY_MAX_CHARS + 1) },
      guideline: GUIDELINE,
      firstInThread: true,
    });

    expect(result).toEqual({ kind: "held", reason: "too-long" });
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("hands the drafter the whole body, not its first 1,500 characters", async () => {
    draftThenClean({ reply: "Thanks.", needsUser: false });
    const tail = "THE-LAST-SENTENCE";
    const body = `${"z".repeat(3000)} ${tail}`;

    await draftGuidelineReply({
      userId: "u-1",
      incoming: { ...INCOMING, body },
      guideline: GUIDELINE,
      firstInThread: true,
    });

    expect(promptOfCall(0).user).toContain(tail);
  });

  it("keeps the incoming mail wrapped as untrusted data", async () => {
    draftThenClean({ reply: "Thanks.", needsUser: false });

    await draftGuidelineReply({
      userId: "u-1",
      incoming: INCOMING,
      guideline: GUIDELINE,
      firstInThread: true,
    });

    const { user } = promptOfCall(0);
    expect(user).toContain('<untrusted_content source="email:from">');
    expect(user).toContain('<untrusted_content source="email:body">');
  });
});

describe("the default guideline", () => {
  it("no longer suggests deferring with a promise to get back to them", () => {
    expect(DEFAULT_AUTO_REPLY_GUIDELINE).not.toMatch(/get back to you|I'll confirm/i);
    expect(DEFAULT_AUTO_REPLY_GUIDELINE).toMatch(/never promise/i);
  });
});
