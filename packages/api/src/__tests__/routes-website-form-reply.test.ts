/**
 * Replies to a website form's mail (QUOTE_REQUEST_FORMS_ENABLED): the one-call
 * reply never goes to the form's own address, nor to the visitor's unseen; the
 * draft is addressed to the visitor. With the flag unset both are as before.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  holdSend: vi.fn(),
  delay: vi.fn(),
}));

vi.mock("../auth.js", () => ({
  requireAuth: async () => {},
  getUserId: () => "user-1",
  resolveEffectiveJwtSecret: () => "test-secret",
}));
vi.mock("../db.js", async () => {
  const { servesMailTexts } = await import("./helpers/mail-texts.js");
  const prisma = {
    emailMessage: {
      findFirst: mocks.findFirst,
      findMany: servesMailTexts(mocks.findMany),
      updateMany: async () => ({ count: 1 }),
    },
    sentMessage: { upsert: async () => ({}) },
    decisionLabel: { updateMany: async () => ({ count: 1 }) },
  };
  return { prisma, db: prisma };
});
vi.mock("../pim/coattendance/coattendance-store.js", () => ({
  loadOwnAddresses: async () => new Set(["me@shop.example.com"]),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => ({}) }));
vi.mock("../learning/voice-profile-extractor.js", () => ({ buildVoicePromptHint: async () => "" }));
vi.mock("../learning/reply-tone.js", () => ({ buildReplyToneHint: async () => "" }));
vi.mock("../llm/openai.js", () => ({
  createCompletion: async () => ({ choices: [{ message: { content: "Hello" } }] }),
  DRAFT_MODEL: "test-draft-model",
}));
vi.mock("../mail/email-attachments.js", () => ({
  listEmailAttachments: async () => [],
  buildAttachmentCandidateProfile: () => null,
}));
vi.mock("../mail/email-candidate-intake.js", () => ({ updateCandidateIntake: vi.fn() }));
vi.mock("../mail/send-queue.js", async (original) => ({
  ...(await original<object>()),
  holdSend: mocks.holdSend,
  sendDelayFor: mocks.delay,
}));
vi.mock("../mail/gmail.js", () => ({
  createEmailDraft: vi.fn(),
  getAuthedClient: vi.fn(),
  resolveMailClient: async () => null,
  sendEmail: mocks.sendEmail,
  getReplyHeaders: async () => ({ messageId: "<orig@example.com>" }),
  GMAIL_TOOLS: [],
}));

import { registerEmailRepliesRoutes } from "../routes/email-replies.js";

const mail = (body: string) => ({
  id: "e1",
  gmailId: "g1",
  threadId: "t1",
  userId: "user-1",
  linkedInboxAccountId: null,
  from: "Shop website <website@forms.example.com>",
  to: "info@shop.example.com",
  cc: null,
  subject: "New submission",
  body,
  htmlBody: null,
  summary: null,
  actionItems: null,
});
const WITH_ADDRESS = mail("Name: Jo\nEmail: jo@example.com\nMessage: What would a gate be?");
const WITHOUT = mail("Name: Jo\nPhone: 555-0100\nMessage: What would a gate be?");

async function post(path: string, payload: object) {
  const app = Fastify();
  await app.register(registerEmailRepliesRoutes, { prefix: "/api/email" });
  const response = await app.inject({ method: "POST", url: `/api/email/e1/${path}`, payload });
  await app.close();
  return response;
}
const given = (row: ReturnType<typeof mail>) => {
  mocks.findFirst.mockResolvedValue(row);
  mocks.findMany.mockResolvedValue([row]);
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.sendEmail.mockResolvedValue({ success: true, messageId: "sent-1" });
  mocks.delay.mockResolvedValue(0);
  given(WITH_ADDRESS);
});
afterEach(() => vi.unstubAllEnvs());

it("replies to the sender, with no extra query, while the flag is unset", async () => {
  expect((await post("reply", { body: "Hi" })).statusCode).toBe(200);
  expect(mocks.sendEmail.mock.calls[0]?.[1]).toBe("website@forms.example.com");
  expect((await post("reply-draft", {})).json().to).toBe("website@forms.example.com");
  expect(mocks.findMany).not.toHaveBeenCalled();
});

describe("with the flag open", () => {
  beforeEach(() => {
    vi.stubEnv("QUOTE_REQUEST_FORMS_ENABLED", "true");
    vi.stubEnv("QUOTE_REQUEST_MODEL_READ_ENABLED", "true");
  });

  it.each([
    ["at once", 0],
    ["held for undo", 10],
  ])("refuses a one-call reply and names the visitor's address: %s", async (_, delay) => {
    mocks.delay.mockResolvedValue(delay);
    const response = await post("reply", { body: "Hi" });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain("jo@example.com");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.holdSend).not.toHaveBeenCalled();
  });

  it("refuses it too when the form holds no address", async () => {
    given(WITHOUT);
    const response = await post("reply", { body: "Hi" });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain("no address");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("addresses the draft to the visitor, or to nobody", async () => {
    expect((await post("reply-draft", {})).json().to).toBe("jo@example.com");
    given(WITHOUT);
    expect((await post("reply-draft", {})).json().to).toBe("");
  });

  const TWO = { ...WITH_ADDRESS, from: "Site <web@hosting.example.net>", receivedAt: new Date() };
  const asking = "이름 : 김하늘\n이메일 : haneul@sky.example.org\n책장 견적 부탁드립니다.";
  it("refuses a request that names another address in a field, and names both", async () => {
    given({ ...TWO, from: "Ann <ann@hosting.example.net>", body: asking });
    const response = await post("reply", { body: "Hi" });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain("ann@hosting.example.net, haneul@sky.example.org");
    expect((await post("reply-draft", {})).json().to).toBe("");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["asks for nothing", asking.replace("견적 부탁드립니다", "잘 받았습니다")],
    [
      "only quotes a mail with one",
      `책장 견적 부탁드립니다.\n\nOn Mon, Jo wrote:\n> Email: jo@sky.example.org`,
    ],
    [
      "signs with its own address",
      "Please send me a quote.\n\nAnn\nEmail: ann@hosting.example.net",
    ],
    ["names one in a sentence", "Please send me a quote. My builder is jo@sky.example.org."],
  ])("answers a person's mail as before when it %s", async (_, body) => {
    given({ ...TWO, from: "Ann <ann@hosting.example.net>", body });
    expect((await post("reply", { body: "Hi" })).statusCode).toBe(200);
    expect(mocks.sendEmail.mock.calls[0]?.[1]).toBe("ann@hosting.example.net");
  });

  it("answers a colleague's request, whose address is at the user's company", async () => {
    given({ ...TWO, from: "Ben <ben@shop.example.com>", body: "Please send me a quote." });
    expect((await post("reply", { body: "Hi" })).statusCode).toBe(200);
  });

  it("leaves a mail from a person alone", async () => {
    given({ ...WITH_ADDRESS, from: "Ann <ann@example.com>" });
    expect((await post("reply", { body: "Hi" })).statusCode).toBe(200);
    expect(mocks.sendEmail.mock.calls[0]?.[1]).toBe("ann@example.com");
  });
});
