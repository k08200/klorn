/**
 * Answer choices (PEOPLE_HOME): what a model returned about one mail, cut down to
 * what may be shown (mail/answer-choices.ts), and the two routes over it
 * (routes/email-answers.ts): dark by default, own mail only, no model call for a
 * mail that carries a caution or was already read.
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.hoisted(() => vi.fn());
const emailFindFirst = vi.hoisted(() => vi.fn());
const mailCautionFor = vi.hoisted(() => vi.fn());
const signedIn = vi.hoisted(() => ({ value: true }));
const entitled = vi.hoisted(() => ({ value: true }));

vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async (
    _req: unknown,
    reply: { code: (n: number) => { send: (b: unknown) => unknown } },
  ) => (signedIn.value ? undefined : reply.code(401).send({ error: "Unauthorized" })),
  getUserId: () => "user-1",
}));
vi.mock("../db.js", () => {
  const prisma = { emailMessage: { findFirst: emailFindFirst } };
  return { prisma, db: prisma };
});
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: async (
    _req: unknown,
    reply: { code: (n: number) => { send: (b: unknown) => unknown } },
  ) => (entitled.value ? undefined : reply.code(403).send({ error: "ENTITLEMENT_REQUIRED" })),
}));
vi.mock("../llm/openai.js", () => ({ createCompletion, DRAFT_MODEL: "test-draft-model" }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../learning/voice-profile-extractor.js", () => ({
  buildVoicePromptHint: vi.fn(async () => ""),
}));
vi.mock("../learning/reply-tone.js", () => ({ buildReplyToneHint: vi.fn(async () => "") }));
vi.mock("../mail/mail-caution.js", () => ({ mailCautionFor }));
vi.mock("../routes/email-replies.js", () => ({
  replyDraftContextFor: vi.fn(async () => ({
    calendarFacts: "",
    senderContext: "",
    threadBrief: "",
  })),
  sendReplyDraftFailure: (reply: { code: (n: number) => { send: (b: unknown) => unknown } }) =>
    reply.code(502).send({ error: "failed" }),
}));

import { clearAnswerSheets, readAnswerSheet } from "../mail/answer-choices.js";
import { registerEmailAnswerRoutes } from "../routes/email-answers.js";

const BODY = "지급 조건을 30일에서\n45일로 바꾸고 싶습니다. 오늘 6시까지 답 부탁드립니다.";
const GOOD = {
  question: "지급 조건을 바꿔도 될까요?",
  change: { label: "지급 조건", from: "30일", to: "45일" },
  highlights: ["30일에서 45일로 바꾸고", "오늘 6시까지"],
  choices: [
    { label: "좋아요", reply: "네, 좋습니다." },
    { label: "30일 유지", reply: "30일로 유지하고 싶습니다." },
  ],
};
const EMAIL = {
  id: "e1",
  gmailId: "g1",
  userId: "user-1",
  threadId: null,
  from: "김하늘 <ha@corp.example>",
  subject: "계약",
  body: BODY,
  snippet: null,
  receivedAt: new Date("2026-12-14T00:00:00Z"),
};

describe("open fields (FOUR_STATES_ENABLED)", () => {
  const MAIL = "Lunch boxes are 12,000 won each. How many do you need by 6?";
  const replies = (...all: string[]) =>
    readAnswerSheet(
      JSON.stringify({ choices: all.map((reply, i) => ({ label: `Answer ${i}`, reply })) }),
      MAIL,
      "Calendar: 15:30 dentist",
    ).choices.map(({ reply }) => reply);

  it("keeps what only the user knows open, and one answer is enough", () => {
    expect(replies("Yes please.\nQuantity: ___")).toHaveLength(1);
  });
  it("drops a reply that decides a number the mail does not name", () => {
    expect(replies("20 boxes, please.", "12000 won is fine.\nQuantity: ___")).toEqual([
      "12000 won is fine.\nQuantity: ___",
    ]);
    expect(replies("15:30 does not work for me.")).toHaveLength(1);
  });
  it("drops any other blank, and a form of blanks", () => {
    expect(replies("Quantity: _____", "Quantity: [number]", "Quantity: __")).toEqual([]);
    expect(replies("a: ___\nb: ___\nc: ___\nd: ___\ne: ___")).toEqual([]);
  });
  it("without them nothing changes: one answer is none", () => {
    const one = JSON.stringify({ choices: [{ label: "Yes", reply: "20 boxes, please." }] });
    expect(readAnswerSheet(one, MAIL).choices).toEqual([]);
  });
});

describe("readAnswerSheet", () => {
  const read = (sheet: unknown) => readAnswerSheet(JSON.stringify(sheet), BODY);
  it("keeps what the mail backs up, across line breaks", () => {
    expect(read(GOOD)).toEqual(GOOD);
  });
  it("drops quotes and values the mail does not contain", () => {
    const sheet = read({
      ...GOOD,
      highlights: ["90일로"],
      change: { ...GOOD.change, to: "60일" },
    });
    expect(sheet.highlights).toEqual([]);
    expect(sheet.change).toBeNull();
  });
  it("drops unfinished replies, and one lone answer is no choice", () => {
    const sheet = read({
      ...GOOD,
      choices: [GOOD.choices[0], { label: "다른 날", reply: "[날짜]에 뵙겠습니다." }],
    });
    expect(sheet.choices).toEqual([]);
  });
  it("shows at most three answers and survives odd shapes", () => {
    const many = [1, 2, 3, 4].map((n) => ({ label: `답 ${n}`, reply: "네." }));
    expect(read({ choices: many }).choices).toHaveLength(3);
    expect(read({ question: 3, change: [], highlights: "x", choices: {} })).toEqual({
      question: null,
      change: null,
      highlights: [],
      choices: [],
    });
  });
});

async function call(method: "GET" | "POST", url: string) {
  const app = Fastify();
  await app.register(async (scope) => registerEmailAnswerRoutes(scope), { prefix: "/api/email" });
  const res = await app.inject({ method, url });
  await app.close();
  return res;
}
const choices = () => call("POST", "/api/email/e1/answer-choices?lang=ko");

describe("routes", () => {
  beforeEach(() => {
    process.env.UNIFIED_HOME = "true";
    process.env.SHELL_V3 = "true";
    process.env.PEOPLE_HOME = "true";
    entitled.value = true;
    clearAnswerSheets();
    emailFindFirst.mockReset().mockResolvedValue(EMAIL);
    mailCautionFor.mockReset().mockResolvedValue(null);
    createCompletion
      .mockReset()
      .mockResolvedValue({ choices: [{ message: { content: JSON.stringify(GOOD) } }] });
  });
  afterEach(() => {
    delete process.env.UNIFIED_HOME;
    delete process.env.SHELL_V3;
    delete process.env.PEOPLE_HOME;
  });

  it.each(["UNIFIED_HOME", "SHELL_V3", "PEOPLE_HOME"])("both are 404 without %s", async (flag) => {
    delete process.env[flag];
    expect((await choices()).statusCode).toBe(404);
    // Nor does a stranger learn that the route exists: 404, not 401.
    signedIn.value = false;
    try {
      for (const res of [await choices(), await call("GET", "/api/email/e1/caution")]) {
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: "Not Found", statusCode: 404 });
      }
      process.env[flag] = "true";
      expect((await choices()).statusCode).toBe(401);
    } finally {
      signedIn.value = true;
    }
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("answers from one model call, then from the cache", async () => {
    const first = await choices();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ emailId: "e1", cached: false, ...GOOD });
    expect((await choices()).json()).toMatchObject({ cached: true, choices: GOOD.choices });
    expect(createCompletion).toHaveBeenCalledTimes(1);
    expect(emailFindFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", OR: [{ id: "e1" }, { gmailId: "e1" }] },
    });
  });

  it("writes nothing for a mail with a caution", async () => {
    const caution = { reasons: [{ kind: "firstMail" }], knownContact: null };
    mailCautionFor.mockResolvedValue(caution);
    expect((await choices()).json()).toMatchObject({ choices: [], question: null });
    expect(createCompletion).not.toHaveBeenCalled();
    entitled.value = false;
    expect((await call("GET", "/api/email/e1/caution")).json()).toEqual({ emailId: "e1", caution });
  });

  it("needs the paid plan, and the caller's own mail", async () => {
    entitled.value = false;
    expect((await choices()).statusCode).toBe(403);
    entitled.value = true;
    emailFindFirst.mockResolvedValue(null);
    expect((await choices()).statusCode).toBe(404);
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("a reply that is not JSON is a failure, and is not cached", async () => {
    createCompletion.mockResolvedValueOnce({ choices: [{ message: { content: "sorry" } }] });
    expect((await choices()).statusCode).toBe(502);
    expect((await choices()).statusCode).toBe(200);
  });
});
