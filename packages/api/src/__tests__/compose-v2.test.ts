/**
 * Compose v2 (COMPOSE_V2_ENABLED, mobile stage 2b-1): Cc / Bcc on POST
 * /api/email/send and the recipient autocomplete GET /api/email/recipients.
 *
 * - Flag off: a non-empty cc / bcc is refused with 400 (never silently
 *   dropped), an empty one changes nothing, and /recipients is a dark 404.
 * - Flag on: each address is checked as a single plain recipient, duplicates
 *   of To and of each other are removed, at most 20 recipients in all; the
 *   provider gets the lists, the receipt hash covers them, and every recipient
 *   counts as an outbound engagement.
 * - The hash of a one-recipient send is byte-identical to v1.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";
import {
  buildPlainTextMime,
  checkExtraRecipients,
  MAX_RECIPIENTS,
} from "../mail/outbound-message.js";
import {
  mergeRecipients,
  parseRecipientsQuery,
  RECIPIENTS_MAX_LIMIT,
} from "../routes/email-recipients.js";

const order = vi.hoisted(() => [] as string[]);
const db = vi.hoisted(() => ({
  receiptCreate: vi.fn(),
  receiptUpdateMany: vi.fn(),
  linkedFindFirst: vi.fn(),
  emailFindFirst: vi.fn(),
  emailUpdateMany: vi.fn(async () => ({ count: 1 })),
  sentUpsert: vi.fn(async () => ({})),
  engagedFindMany: vi.fn(async () => [] as unknown[]),
  contactFindMany: vi.fn(async () => [] as unknown[]),
  emailFindMany: vi.fn(async () => [] as unknown[]),
}));
const gmail = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  createEmailDraft: vi.fn(),
  getAuthedClient: vi.fn(),
  getReplyHeaders: vi.fn(),
  markAsRead: vi.fn(),
  toggleReadGmail: vi.fn(),
  toggleStarGmail: vi.fn(),
  trashEmail: vi.fn(),
  untrashEmail: vi.fn(),
  archiveEmail: vi.fn(),
  unarchiveEmail: vi.fn(),
  GMAIL_TOOLS: [],
}));

vi.mock("../db.js", () => {
  const prisma = {
    // Google is connected.
    userToken: { findFirst: async () => ({ id: "google" }) },
    sendReceipt: { create: db.receiptCreate, updateMany: db.receiptUpdateMany },
    linkedInboxAccount: { findFirst: db.linkedFindFirst },
    emailMessage: {
      findFirst: db.emailFindFirst,
      updateMany: db.emailUpdateMany,
      findMany: db.emailFindMany,
    },
    contactEngagementScore: { findMany: db.engagedFindMany },
    contact: { findMany: db.contactFindMany },
    sentMessage: { upsert: db.sentUpsert },
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        email: "test@example.com",
        role: "USER",
        sessionsInvalidatedAt: null,
      })),
    },
    device: {
      findUnique: vi.fn(async () => ({
        id: "device-1",
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/gmail.js", () => gmail);
vi.mock("../mail/email-sync.js", () => ({ syncEmailByGmailId: vi.fn() }));
vi.mock("../analytics.js", () => ({ recordEvent: vi.fn() }));
const engagement = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../learning/contact-engagement.js", () => ({ recordContactEngagement: engagement }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: vi.fn(async () => {}),
  requireOwnSend: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../routes/email.js", () => ({ safeAttachmentFilename: (name: string) => name }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../learning/voice-profile-extractor.js", () => ({
  buildVoicePromptHint: vi.fn(async () => ""),
}));
vi.mock("../llm/openai.js", () => ({ createCompletion: vi.fn(), DRAFT_MODEL: "test-draft-model" }));
vi.mock("../mail/email-attachments.js", () => ({
  listEmailAttachments: vi.fn(async () => []),
  buildAttachmentCandidateProfile: vi.fn(() => null),
}));
vi.mock("../mail/email-candidate-intake.js", () => ({ updateCandidateIntake: vi.fn() }));
const claimSend = vi.hoisted(() => vi.fn());
vi.mock("../mail/send-claim.js", () => ({ claimSend, releaseSend: vi.fn() }));

const TOKEN = signToken({ userId: "user-1", email: "test@example.com" });

async function app() {
  const { registerEmailMutationsRoutes } = await import("../routes/email-mutations.js");
  const { emailRecipientsRoutes } = await import("../routes/email-recipients.js");
  const { composeV2Enabled } = await import("../config.js");
  const instance = Fastify();
  await instance.register(
    async (scope) => {
      await registerEmailMutationsRoutes(scope);
      await scope.register(emailRecipientsRoutes({ gate: composeV2Enabled }));
    },
    { prefix: "/api/email" },
  );
  return instance;
}

async function send(payload: Record<string, unknown>) {
  const instance = await app();
  const res = await instance.inject({
    method: "POST",
    url: "/api/email/send",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
  await instance.close();
  return res;
}

async function recipients(query: string, auth = true) {
  const instance = await app();
  const res = await instance.inject({
    method: "GET",
    url: `/api/email/recipients${query}`,
    headers: auth ? { authorization: `Bearer ${TOKEN}` } : {},
  });
  await instance.close();
  return res;
}

const MAIL = { to: "alice@example.com", subject: "Hi", body: "Hello" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "true");
  vi.stubEnv("COMPOSE_V2_ENABLED", "true");
  db.receiptCreate.mockResolvedValue({ id: "rcpt-1" });
  db.receiptUpdateMany.mockResolvedValue({ count: 1 });
  db.linkedFindFirst.mockResolvedValue(null);
  gmail.sendEmail.mockResolvedValue({ success: true, messageId: "sent-1", threadId: "t-9" });
});

afterEach(() => vi.unstubAllEnvs());

describe("sendEmailPayloadHash with Cc / Bcc", () => {
  it("is v1-identical when a send has none", () => {
    const v1 = sendEmailPayloadHash(MAIL);
    expect(sendEmailPayloadHash({ ...MAIL, cc: [], bcc: [] })).toBe(v1);
    expect(sendEmailPayloadHash({ ...MAIL, cc: undefined })).toBe(v1);
  });

  it("covers the lists: adding, dropping or moving a recipient changes the hash", () => {
    const base = sendEmailPayloadHash({ ...MAIL, cc: ["b@example.com"] });
    expect(base).not.toBe(sendEmailPayloadHash(MAIL));
    expect(sendEmailPayloadHash({ ...MAIL, bcc: ["b@example.com"] })).not.toBe(base);
    expect(sendEmailPayloadHash({ ...MAIL, cc: ["b@example.com", "c@example.com"] })).not.toBe(
      base,
    );
  });

  it("ignores order and case within a list", () => {
    expect(sendEmailPayloadHash({ ...MAIL, cc: ["B@example.com", "c@example.com"] })).toBe(
      sendEmailPayloadHash({ ...MAIL, cc: ["c@example.com", "b@example.com"] }),
    );
  });
});

describe("checkExtraRecipients", () => {
  it("trims, drops blanks and removes duplicates of To and of each other", () => {
    expect(
      checkExtraRecipients("alice@example.com", {
        cc: [" bob@example.com ", "", "ALICE@example.com", "bob@EXAMPLE.com"],
        bcc: ["bob@example.com", "carol@example.com"],
      }),
    ).toEqual({ cc: ["bob@example.com"], bcc: ["carol@example.com"] });
  });

  it("refuses a smuggled list, a bad address, a no-reply sender and a non-string", () => {
    for (const cc of [
      ["a@example.com, b@example.com"],
      ["a@example.com; b@example.com"],
      ["not an address"],
      ["noreply@example.com"],
      [42 as unknown as string],
    ]) {
      expect(checkExtraRecipients("alice@example.com", { cc })).toHaveProperty("error");
    }
  });

  it(`allows at most ${MAX_RECIPIENTS} recipients in all`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `p${i}@example.com`);
    expect(
      checkExtraRecipients("alice@example.com", { cc: many(MAX_RECIPIENTS - 1) }),
    ).not.toHaveProperty("error");
    expect(checkExtraRecipients("alice@example.com", { cc: many(MAX_RECIPIENTS) })).toHaveProperty(
      "error",
    );
  });
});

describe("Cc / Bcc headers", () => {
  it("writes Cc and Bcc for the Gmail API (which strips Bcc before delivery)", () => {
    const mime = buildPlainTextMime("alice@example.com", "Hi", "Hello", [], {
      cc: ["bob@example.com", "carol@example.com"],
      bcc: ["dave@example.com"],
    });
    expect(mime).toContain("\r\nCc: bob@example.com, carol@example.com\r\n");
    expect(mime).toContain("\r\nBcc: dave@example.com\r\n");
  });

  it("never writes Bcc into a standalone (SMTP / Sent copy) message", () => {
    const mime = buildPlainTextMime(
      "alice@example.com",
      "Hi",
      "Hello",
      [],
      { cc: ["bob@example.com"], bcc: ["dave@example.com"] },
      { from: "me@example.com", messageId: "<m@example.com>", date: new Date(0) },
    );
    expect(mime).toContain("Cc: bob@example.com");
    expect(mime).not.toMatch(/bcc|dave@example\.com/i);
  });

  it("writes no Cc line when there is none", () => {
    expect(buildPlainTextMime("alice@example.com", "Hi", "Hello")).not.toMatch(/^Cc:/m);
  });
});

describe("POST /api/email/send — flag off", () => {
  beforeEach(() => vi.stubEnv("COMPOSE_V2_ENABLED", ""));

  it("refuses a non-empty cc or bcc with 400 and sends nothing", async () => {
    for (const extra of [{ cc: ["bob@example.com"] }, { bcc: ["bob@example.com"] }]) {
      const res = await send({ ...MAIL, ...extra });
      expect(res.statusCode).toBe(400);
    }
    expect(gmail.sendEmail).not.toHaveBeenCalled();
    expect(db.receiptCreate).not.toHaveBeenCalled();
  });

  it("an empty cc / bcc is the one-recipient send it always was", async () => {
    const res = await send({ ...MAIL, cc: [], bcc: null });
    expect(res.statusCode).toBe(200);
    // The primary inbox keeps its exact call: no options object at all.
    expect(gmail.sendEmail).toHaveBeenCalledWith(
      "user-1",
      MAIL.to,
      MAIL.subject,
      MAIL.body,
      [],
      undefined,
    );
    expect(db.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ payloadHash: sendEmailPayloadHash(MAIL) }),
      }),
    );
  });
});

describe("POST /api/email/send — flag on", () => {
  it("hands the checked lists to the provider and the receipt covers them", async () => {
    const res = await send({
      ...MAIL,
      cc: ["bob@example.com", "alice@example.com"],
      bcc: ["carol@example.com"],
    });
    expect(res.statusCode).toBe(200);
    expect(gmail.sendEmail).toHaveBeenCalledWith("user-1", MAIL.to, MAIL.subject, MAIL.body, [], {
      cc: ["bob@example.com"],
      bcc: ["carol@example.com"],
    });
    const payloadHash = sendEmailPayloadHash({
      ...MAIL,
      cc: ["bob@example.com"],
      bcc: ["carol@example.com"],
    });
    expect(res.json().receipt.payloadHash).toBe(payloadHash);
    expect(db.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ payloadHash }) }),
    );
  });

  it("counts every recipient as an outbound engagement", async () => {
    await send({ ...MAIL, cc: ["bob@example.com"], bcc: ["carol@example.com"] });
    expect(engagement.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      "alice@example.com",
      "bob@example.com",
      "carol@example.com",
    ]);
  });

  it("refuses a bad list with 400 before anything is written", async () => {
    for (const extra of [
      { cc: "bob@example.com" },
      { cc: ["bob@example.com, eve@example.com"] },
      { bcc: ["not an address"] },
      { cc: Array.from({ length: MAX_RECIPIENTS }, (_, i) => `p${i}@example.com`) },
    ]) {
      const res = await send({ ...MAIL, ...extra });
      expect(res.statusCode).toBe(400);
    }
    expect(gmail.sendEmail).not.toHaveBeenCalled();
    expect(db.receiptCreate).not.toHaveBeenCalled();
  });

  it("is refused to a user outside the cohort", async () => {
    vi.stubEnv("COMPOSE_V2_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    const res = await send({ ...MAIL, cc: ["bob@example.com"] });
    expect(res.statusCode).toBe(400);
    expect(gmail.sendEmail).not.toHaveBeenCalled();
  });
});

describe("parseRecipientsQuery / mergeRecipients", () => {
  it("validates q and limit", () => {
    expect(parseRecipientsQuery({})).toEqual({ ok: true, q: "", limit: 6 });
    expect(parseRecipientsQuery({ q: " Bo ", limit: "3" })).toEqual({
      ok: true,
      q: "Bo",
      limit: 3,
    });
    expect(parseRecipientsQuery({ q: ["a"] })).toMatchObject({ ok: false });
    expect(parseRecipientsQuery({ q: "x".repeat(101) })).toMatchObject({ ok: false });
    expect(parseRecipientsQuery({ limit: String(RECIPIENTS_MAX_LIMIT + 1) })).toMatchObject({
      ok: false,
    });
    expect(parseRecipientsQuery({ limit: "0" })).toMatchObject({ ok: false });
  });

  it("keeps rank order, fills a missing name, drops unsendable and unmatched rows", () => {
    expect(
      mergeRecipients(
        [
          [{ name: null, address: "Bob@Example.com" }],
          [
            { name: "Bob Kim", address: "bob@example.com" },
            { name: "Bora", address: "bora@example.com" },
          ],
          [
            { name: "Alerts", address: "noreply@bob.example.com" },
            { name: "Zed", address: "zed@example.com" },
            { name: null, address: "" },
          ],
        ],
        "bo",
        5,
      ),
    ).toEqual([
      { name: "Bob Kim", address: "bob@example.com" },
      { name: "Bora", address: "bora@example.com" },
    ]);
  });

  it("stops at the limit", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({
      name: null,
      address: `p${i}@example.com`,
    }));
    expect(mergeRecipients([rows], "", 4)).toHaveLength(4);
  });
});

describe("GET /api/email/recipients", () => {
  it("is Fastify's default 404 while the flag is off, even unauthenticated", async () => {
    vi.stubEnv("COMPOSE_V2_ENABLED", "");
    const res = await recipients("?q=bo", false);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      message: "Route GET:/api/email/recipients?q=bo not found",
      error: "Not Found",
      statusCode: 404,
    });
    expect(db.engagedFindMany).not.toHaveBeenCalled();
  });

  it("needs a session when on", async () => {
    expect((await recipients("?q=bo", false)).statusCode).toBe(401);
  });

  it("merges the caller's own sources, most-written first", async () => {
    db.engagedFindMany.mockResolvedValue([{ contactEmail: "bob@example.com" }]);
    db.contactFindMany.mockResolvedValue([{ name: "Bob Kim", email: "bob@example.com" }]);
    db.emailFindMany.mockResolvedValue([
      { from: "Bora Lee <bora@example.com>" },
      { from: "Notifications <notifications@bob.example.com>" },
    ]);
    const res = await recipients("?q=bo&limit=5");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      recipients: [
        { name: "Bob Kim", address: "bob@example.com" },
        { name: "Bora Lee", address: "bora@example.com" },
      ],
    });
    for (const call of [db.engagedFindMany, db.contactFindMany, db.emailFindMany]) {
      expect(call).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ userId: "user-1" }) }),
      );
    }
  });

  it("answers 400 to a bad query", async () => {
    expect((await recipients("?limit=99")).statusCode).toBe(400);
  });
});
