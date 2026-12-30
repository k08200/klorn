/**
 * POST /api/email/:id/suggested-replies (MAIL_V3, mail.md §12 A8): three
 * one-line replies for the reader's chips, from the same draft generation as
 * /reply-options, in a fixed order, cached per (user, mail) so a repeat costs
 * no LLM call. The default 404 while MAIL_V3 is closed to the caller; the
 * caller's own mail only.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.hoisted(() => vi.fn());
const emailFindFirst = vi.hoisted(() => vi.fn());

vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async () => {},
  getUserId: () => "user-1",
}));
vi.mock("../db.js", () => {
  const prisma = { emailMessage: { findFirst: emailFindFirst } };
  return { prisma, db: prisma };
});
vi.mock("../llm/openai.js", () => ({ createCompletion, DRAFT_MODEL: "test-draft-model" }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../learning/voice-profile-extractor.js", () => ({
  buildVoicePromptHint: vi.fn(async () => ""),
}));
vi.mock("../mail/email-attachments.js", () => ({
  listEmailAttachments: vi.fn(async () => []),
  buildAttachmentCandidateProfile: vi.fn(() => null),
}));
vi.mock("../mail/email-candidate-intake.js", () => ({ updateCandidateIntake: vi.fn() }));
vi.mock("../mail/gmail.js", () => ({
  createEmailDraft: vi.fn(),
  getAuthedClient: vi.fn(),
  GMAIL_TOOLS: [],
}));

import { listEmailAttachments } from "../mail/email-attachments.js";
import { toSuggestedReply } from "../mail/reply-presets.js";
import { clearSuggestedReplyCache, registerEmailRepliesRoutes } from "../routes/email-replies.js";

const EMAIL = {
  id: "e1",
  gmailId: "g1",
  userId: "user-1",
  threadId: null,
  from: "Boss <boss@corp.com>",
  subject: "Move our call?",
  body: "Can we move our call to 3pm?",
  summary: null,
  actionItems: null,
  category: null,
  keyPoints: null,
  receivedAt: new Date("2026-12-14T00:00:00Z"),
};

async function post(url = "/api/email/e1/suggested-replies") {
  const app = Fastify();
  await app.register(registerEmailRepliesRoutes, { prefix: "/api/email" });
  const res = await app.inject({ method: "POST", url });
  await app.close();
  return res;
}

beforeEach(() => {
  createCompletion.mockReset();
  emailFindFirst.mockReset();
  emailFindFirst.mockResolvedValue(EMAIL);
  clearSuggestedReplyCache();
  process.env.MAIL_V3 = "true";
  createCompletion.mockImplementation(async (req: { messages: { content: string }[] }) => {
    const user = req.messages[1].content;
    const text = user.includes("accepts")
      ? "Yes, 3pm works for me.\n\nBest,\nMe"
      : user.includes("declines")
        ? "Sorry, 3pm doesn't work today."
        : "Which day did you mean?";
    return { choices: [{ message: { content: text } }] };
  });
});

afterEach(() => {
  delete process.env.MAIL_V3;
});

describe("POST /api/email/:id/suggested-replies", () => {
  it("three one-line replies in a fixed order, from the draft generation", async () => {
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      emailId: "e1",
      cached: false,
      replies: [
        { tone: "accept", text: "Yes, 3pm works for me." },
        { tone: "decline", text: "Sorry, 3pm doesn't work today." },
        { tone: "info", text: "Which day did you mean?" },
      ],
    });
    expect(createCompletion).toHaveBeenCalledTimes(3);
    expect(emailFindFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", OR: [{ id: "e1" }, { gmailId: "e1" }] },
    });
  });

  it("a repeat comes from the cache: no LLM call", async () => {
    await post();
    createCompletion.mockClear();
    const again = await post();
    expect(again.json().cached).toBe(true);
    expect(again.json().replies).toHaveLength(3);
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("an empty draft is dropped and the partial answer is not cached", async () => {
    createCompletion.mockResolvedValueOnce({ choices: [{ message: { content: "  " } }] });
    const res = await post();
    expect(res.json().replies).toHaveLength(2);
    createCompletion.mockClear();
    await post();
    expect(createCompletion).toHaveBeenCalledTimes(3);
  });

  // knownFileNames (mail/reply-draft-claims.ts): only Gmail's empty list means
  // that there is no file.
  it.each([
    ["Gmail, no file", "18f3a9c0d1e2b3a4", [], "Files on this email: none"],
    ["Outlook, no rows", "outlook:me@corp.com:AAMk", [], "Files on this email: not known"],
    ["IMAP, no rows", "naver-imap:me@corp.com:42", [], "Files on this email: not known"],
    ["Outlook, one row", "outlook:me@corp.com:AAMk", [{ filename: "a.pdf" }], "a.pdf"],
  ])("honest drafts, %s", async (_name, gmailId, files, line) => {
    vi.stubEnv("HONEST_REPLY_DRAFTS_ENABLED", "true");
    vi.mocked(listEmailAttachments).mockResolvedValueOnce(files as never);
    emailFindFirst.mockResolvedValue({ ...EMAIL, gmailId });
    createCompletion.mockResolvedValue({ choices: [{ message: { content: "Fine by me." } }] });
    expect((await post()).statusCode).toBe(200);
    expect(createCompletion).toHaveBeenCalledTimes(3);
    for (const [request] of createCompletion.mock.calls) {
      expect(request.messages[1].content).toContain(line);
    }
    vi.unstubAllEnvs();
  });

  it("not the caller's mail: 404, no LLM call", async () => {
    emailFindFirst.mockResolvedValue(null);
    const res = await post();
    expect(res.statusCode).toBe(404);
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it("the default 404 while MAIL_V3 is closed", async () => {
    delete process.env.MAIL_V3;
    const res = await post();
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "Not Found" });
    expect(emailFindFirst).not.toHaveBeenCalled();
  });

  it("toSuggestedReply keeps the first line and clips a long one", () => {
    expect(toSuggestedReply("\n  Sure thing.  \nThanks")).toBe("Sure thing.");
    expect(toSuggestedReply("Hi Nadia,\n\nYes, book it.")).toBe("Yes, book it.");
    const long = toSuggestedReply("x".repeat(300));
    expect(long).toHaveLength(160);
    expect(long.endsWith("…")).toBe(true);
    expect(toSuggestedReply("")).toBe("");
  });
});
