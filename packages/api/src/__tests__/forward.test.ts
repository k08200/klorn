/**
 * Forward (POST /api/email/:id/forward, COMPOSE_V2_ENABLED — mobile stage 2b-2).
 *
 * - Dark 404 while the flag is off.
 * - Always receipted (forward_external), whatever MANUAL_SEND_RECEIPTS_ENABLED
 *   says: the receipt row is written before the provider call, and a forward
 *   whose receipt cannot be written is refused with nothing sent.
 * - The hash covers the mail, To, the note and Cc / Bcc; a bare { gmailId, to }
 *   hashes exactly as before the note and lists existed. A device hash that
 *   differs is a 409 with nothing written or sent.
 * - The forward leaves from the inbox the mail arrived in, never another one.
 */

import crypto from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { forwardExternalPayloadHash } from "../judge/attention-floor.js";
import {
  buildForwardBody,
  type ForwardedEmail,
  forwardSubject,
  forwardText,
} from "../mail/forward.js";
import { parseForwardBody } from "../routes/email-forward.js";

const order = vi.hoisted(() => [] as string[]);
const db = vi.hoisted(() => ({
  receiptCreate: vi.fn(),
  receiptUpdateMany: vi.fn(),
  linkedFindFirst: vi.fn(),
  emailFindFirst: vi.fn(),
  attachmentCount: vi.fn(async () => 0),
  attachmentFindMany: vi.fn(async () => [] as unknown[]),
}));
const bytes = vi.hoisted(() => ({ open: vi.fn(), fetch: vi.fn() }));
const provider = vi.hoisted(() => ({ sendEmail: vi.fn(), mailActionsFor: vi.fn() }));
const sent = vi.hoisted(() => vi.fn(async () => true));
const engagement = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("../db.js", () => {
  const prisma = {
    sendReceipt: { create: db.receiptCreate, updateMany: db.receiptUpdateMany },
    linkedInboxAccount: { findFirst: db.linkedFindFirst },
    emailMessage: { findFirst: db.emailFindFirst },
    emailAttachment: { count: db.attachmentCount, findMany: db.attachmentFindMany },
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
vi.mock("../mail/providers/dispatch.js", () => ({
  mailActionsFor: provider.mailActionsFor,
  canSendFrom: async () => true,
}));
vi.mock("../mail/attachment-bytes.js", () => ({ openAttachmentSource: bytes.open }));
vi.mock("../mail/sent-messages.js", () => ({ recordSentMessage: sent }));
vi.mock("../learning/contact-engagement.js", () => ({ recordContactEngagement: engagement }));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: vi.fn(async () => {}),
  requireOwnSend: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const TOKEN = signToken({ userId: "user-1", email: "test@example.com" });

const MAIL: ForwardedEmail = {
  id: "email-1",
  gmailId: "gm-1",
  linkedInboxAccountId: null,
  from: "Seoyeon <seoyeon@partner.example>",
  to: "me@example.com",
  cc: "kim@partner.example",
  subject: "계약서 수정본",
  receivedAt: new Date("2026-12-15T09:30:00Z"),
  body: "3조와 7조를 고쳤어요.",
  htmlBody: null,
  snippet: "3조와 7조",
};

async function forward(payload: Record<string, unknown>, id = "email-1") {
  const { emailForwardRoutes } = await import("../routes/email-forward.js");
  const { composeV2Enabled } = await import("../config.js");
  const instance = Fastify();
  await instance.register(emailForwardRoutes({ gate: composeV2Enabled }), {
    prefix: "/api/email",
  });
  const res = await instance.inject({
    method: "POST",
    url: `/api/email/${id}/forward`,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
  await instance.close();
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  vi.stubEnv("COMPOSE_V2_ENABLED", "true");
  vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "false");
  db.emailFindFirst.mockResolvedValue(MAIL);
  db.linkedFindFirst.mockResolvedValue({ id: "linked-1", provider: "NAVER" });
  db.attachmentCount.mockResolvedValue(0);
  db.attachmentFindMany.mockResolvedValue([]);
  bytes.fetch.mockImplementation(async (part: { gmailAttachmentId: string }) => ({
    ok: true,
    bytes: Buffer.from(`bytes-of-${part.gmailAttachmentId}`),
  }));
  bytes.open.mockResolvedValue({ ok: true, fetch: bytes.fetch });
  db.receiptCreate.mockImplementation(async () => {
    order.push("receipt");
    return { id: "rcpt-1" };
  });
  db.receiptUpdateMany.mockResolvedValue({ count: 1 });
  provider.sendEmail.mockImplementation(async () => {
    order.push("send");
    return { success: true, messageId: "sent-1", threadId: "t-1" };
  });
  provider.mailActionsFor.mockResolvedValue({ sendEmail: provider.sendEmail });
});

afterEach(() => vi.unstubAllEnvs());

describe("forwardExternalPayloadHash", () => {
  it("hashes a bare { gmailId, to } exactly as before the note and lists", () => {
    const v1 = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({ v: "v1", action: "forward_external", gmailId: "gm-1", to: "a@x.example" }),
      )
      .digest("hex");
    expect(forwardExternalPayloadHash({ gmailId: "gm-1", to: " A@x.example" })).toBe(v1);
    expect(
      forwardExternalPayloadHash({
        gmailId: "gm-1",
        to: "a@x.example",
        note: "  ",
        cc: [],
        bcc: [],
      }),
    ).toBe(v1);
  });

  it("covers the note and the lists", () => {
    const base = { gmailId: "gm-1", to: "a@x.example" };
    const hashes = new Set([
      forwardExternalPayloadHash(base),
      forwardExternalPayloadHash({ ...base, note: "FYI" }),
      forwardExternalPayloadHash({ ...base, note: "FYI." }),
      forwardExternalPayloadHash({ ...base, cc: ["b@x.example"] }),
      forwardExternalPayloadHash({ ...base, bcc: ["b@x.example"] }),
    ]);
    expect(hashes.size).toBe(5);
  });
});

describe("forward message", () => {
  it("prefixes Fwd: once", () => {
    expect(forwardSubject("계약서")).toBe("Fwd: 계약서");
    expect(forwardSubject(" Fwd: 계약서")).toBe("Fwd: 계약서");
    expect(forwardSubject("전달: 계약서")).toBe("전달: 계약서");
  });

  it("writes the note, the forwarded header block and the original text", () => {
    expect(buildForwardBody(MAIL, "확인 부탁드려요.\n")).toBe(
      [
        "확인 부탁드려요.",
        "",
        "---------- Forwarded message ---------",
        "From: Seoyeon <seoyeon@partner.example>",
        "Date: Tue, 15 Dec 2026 09:30:00 GMT",
        "Subject: 계약서 수정본",
        "To: me@example.com",
        "Cc: kim@partner.example",
        "",
        "3조와 7조를 고쳤어요.",
        "",
      ].join("\n"),
    );
  });

  it("falls back to the HTML's text, and leaves out an empty note and Cc", () => {
    const body = buildForwardBody(
      { ...MAIL, cc: null, body: null, htmlBody: "<p>Hello <b>there</b></p>" },
      "",
    );
    expect(body.startsWith("---------- Forwarded message")).toBe(true);
    expect(body).not.toContain("Cc:");
    expect(body).toContain("Hello there");
  });
});

describe("whether Klorn holds the whole mail", () => {
  const complete = (gmailId: string, length: number) =>
    forwardText({ ...MAIL, gmailId, body: "a".repeat(length) }).complete;

  it("doubts the length only where a stored body is cut", () => {
    expect(complete("gm-1", 60_000)).toBe(true);
    expect(complete("outlook:me@x.example:1", 60_000)).toBe(true);
    for (const id of ["naver-imap:me@naver.com:101", "klorn:e-1"]) {
      expect(complete(id, 49_998)).toBe(true);
      expect(complete(id, 49_999)).toBe(false);
      expect(complete(id, 50_000)).toBe(false);
    }
  });
});

describe("parseForwardBody", () => {
  it("refuses a bad To, a smuggled list, a bad note, bad lists and a bad hash", () => {
    for (const body of [
      {},
      { to: "nope" },
      { to: "a@x.example, b@x.example" },
      { to: "a@x.example", note: 3 },
      { to: "a@x.example", note: "x".repeat(20_001) },
      { to: "a@x.example", cc: "b@x.example" },
      { to: "a@x.example", cc: ["bad"] },
      { to: "a@x.example", confirmedHash: "abc" },
    ]) {
      expect(parseForwardBody(body).ok).toBe(false);
    }
  });

  it("dedupes Cc / Bcc against To", () => {
    const parsed = parseForwardBody({
      to: "a@x.example",
      cc: ["A@x.example", "b@x.example"],
      bcc: ["b@x.example"],
    });
    expect(parsed).toEqual({
      ok: true,
      payload: { to: "a@x.example", note: "", cc: ["b@x.example"], bcc: [], attachmentIds: [] },
      confirmedHash: null,
      confirmedTextHash: null,
      requestId: null,
    });
  });
});

describe("POST /api/email/:id/forward", () => {
  it("is Fastify's default 404 while the flag is off", async () => {
    vi.stubEnv("COMPOSE_V2_ENABLED", "false");
    const res = await forward({ to: "a@x.example" });
    expect(res.statusCode).toBe(404);
    expect(db.receiptCreate).not.toHaveBeenCalled();
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("writes the receipt first (receipts flag off), then forwards from the primary inbox", async () => {
    db.attachmentCount.mockResolvedValue(2);
    const res = await forward({ to: "a@x.example", note: "FYI", cc: ["c@x.example"] });
    expect(res.statusCode).toBe(200);
    expect(order).toEqual(["receipt", "send"]);
    const hash = forwardExternalPayloadHash({
      gmailId: "gm-1",
      to: "a@x.example",
      note: "FYI",
      cc: ["c@x.example"],
    });
    expect(db.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          route: "forward",
          action: "forward_external",
          payloadHash: hash,
          inbox: "primary",
          emailId: "email-1",
        }),
      }),
    );
    expect(provider.mailActionsFor).toHaveBeenCalledWith("user-1", null);
    const [uid, to, subject, body, attachments, options] = provider.sendEmail.mock.calls[0];
    expect([uid, to, subject, attachments, options]).toEqual([
      "user-1",
      "a@x.example",
      "Fwd: 계약서 수정본",
      [],
      { cc: ["c@x.example"] },
    ]);
    expect(body).toBe(buildForwardBody(MAIL, "FYI"));
    expect(res.json()).toMatchObject({
      success: true,
      subject: "Fwd: 계약서 수정본",
      omittedAttachments: 2,
      receipt: { id: "rcpt-1", action: "forward_external", payloadHash: hash },
    });
    expect(db.receiptUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT" }) }),
    );
    expect(engagement).toHaveBeenCalledTimes(2);
    expect(sent).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ gmailId: "sent-1", inbox: "primary", origin: "user" }),
    );
  });

  it("leaves from the linked inbox the mail arrived in", async () => {
    db.emailFindFirst.mockResolvedValue({ ...MAIL, linkedInboxAccountId: "linked-1" });
    const res = await forward({ to: "a@x.example" });
    expect(res.statusCode).toBe(200);
    expect(db.linkedFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "linked-1", userId: "user-1" } }),
    );
    expect(provider.mailActionsFor).toHaveBeenCalledWith("user-1", "linked-1");
    expect(provider.sendEmail.mock.calls[0][5]).toEqual({ linkedInboxAccountId: "linked-1" });
  });

  it("refuses with 404 when that inbox is no longer the caller's, sending nothing", async () => {
    db.emailFindFirst.mockResolvedValue({ ...MAIL, linkedInboxAccountId: "linked-1" });
    db.linkedFindFirst.mockResolvedValue(null);
    const res = await forward({ to: "a@x.example" });
    expect(res.statusCode).toBe(404);
    expect(db.receiptCreate).not.toHaveBeenCalled();
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("is a 404 for a mail that is not the caller's", async () => {
    db.emailFindFirst.mockResolvedValue(null);
    const res = await forward({ to: "a@x.example" });
    expect(res.statusCode).toBe(404);
    expect(db.emailFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "email-1", userId: "user-1" } }),
    );
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("accepts the device's hash when it matches and refuses with 409 when it does not", async () => {
    const good = forwardExternalPayloadHash({ gmailId: "gm-1", to: "a@x.example", note: "FYI" });
    expect(
      (await forward({ to: "a@x.example", note: "FYI", confirmedHash: good })).statusCode,
    ).toBe(200);
    vi.clearAllMocks();
    provider.mailActionsFor.mockResolvedValue({ sendEmail: provider.sendEmail });
    const res = await forward({ to: "a@x.example", note: "FYI!", confirmedHash: good });
    expect(res.statusCode).toBe(409);
    expect(db.receiptCreate).not.toHaveBeenCalled();
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("sends nothing when the receipt cannot be written (503)", async () => {
    db.receiptCreate.mockRejectedValue(new Error("db down"));
    const res = await forward({ to: "a@x.example" });
    expect(res.statusCode).toBe(503);
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("settles a refused provider send as REFUSED and answers 400", async () => {
    provider.sendEmail.mockResolvedValue({ error: "quota" });
    const res = await forward({ to: "a@x.example" });
    expect(res.statusCode).toBe(400);
    expect(db.receiptUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "REFUSED" }) }),
    );
    expect(sent).not.toHaveBeenCalled();
  });

  it("answers 400 to a bad body before anything is read", async () => {
    const res = await forward({ to: "a@x.example, b@x.example" });
    expect(res.statusCode).toBe(400);
    expect(db.emailFindFirst).not.toHaveBeenCalled();
  });
});

describe("forwarding the original's attachments (2b-3)", () => {
  const ROWS = [
    {
      id: "att-1",
      gmailAttachmentId: "g-1",
      partKey: "2",
      filename: "계약서.pdf",
      mimeType: "application/PDF; name=x",
      size: 100,
    },
    {
      id: "att-2",
      gmailAttachmentId: "g-2",
      partKey: "3",
      filename: 'sign"1.png',
      mimeType: "image/png",
      size: 50,
    },
  ];

  it("hashes attachmentIds only when present, order-insensitive", () => {
    const bare = forwardExternalPayloadHash({ gmailId: "gm-1", to: "a@x.example" });
    expect(
      forwardExternalPayloadHash({ gmailId: "gm-1", to: "a@x.example", attachmentIds: [] }),
    ).toBe(bare);
    const two = forwardExternalPayloadHash({
      gmailId: "gm-1",
      to: "a@x.example",
      attachmentIds: ["att-2", "att-1"],
    });
    expect(two).not.toBe(bare);
    expect(
      forwardExternalPayloadHash({
        gmailId: "gm-1",
        to: "a@x.example",
        attachmentIds: ["att-1", "att-2"],
      }),
    ).toBe(two);
  });

  it("carries the picked files from the mail's own mailbox, receipted with their ids", async () => {
    db.attachmentCount.mockResolvedValue(3);
    db.attachmentFindMany.mockResolvedValue(ROWS);
    const hash = forwardExternalPayloadHash({
      gmailId: "gm-1",
      to: "a@x.example",
      attachmentIds: ["att-1", "att-2"],
    });
    const res = await forward({
      to: "a@x.example",
      attachmentIds: ["att-2", "att-1", "att-2"],
      confirmedHash: hash,
    });
    expect(res.statusCode).toBe(200);
    expect(db.attachmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", emailId: "email-1", id: { in: ["att-2", "att-1"] } },
      }),
    );
    expect(bytes.open).toHaveBeenCalledWith("user-1", expect.objectContaining({ gmailId: "gm-1" }));
    const attachments = provider.sendEmail.mock.calls[0][4];
    expect(attachments).toEqual([
      { filename: "sign_1.png", mimeType: "image/png", content: Buffer.from("bytes-of-g-2") },
      { filename: "계약서.pdf", mimeType: "application/pdf", content: Buffer.from("bytes-of-g-1") },
    ]);
    expect(db.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ payloadHash: hash }) }),
    );
    expect(res.json()).toMatchObject({ attachedCount: 2, omittedAttachments: 1 });
  });

  it("refuses an id that is not an attachment of this mail, writing nothing", async () => {
    db.attachmentFindMany.mockResolvedValue([ROWS[0]]);
    const res = await forward({ to: "a@x.example", attachmentIds: ["att-1", "att-other"] });
    expect(res.statusCode).toBe(400);
    expect(bytes.open).not.toHaveBeenCalled();
    expect(db.receiptCreate).not.toHaveBeenCalled();
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("refuses files over the total cap before fetching any byte", async () => {
    db.attachmentFindMany.mockResolvedValue([{ ...ROWS[0], size: 26 * 1024 * 1024 }]);
    const res = await forward({ to: "a@x.example", attachmentIds: ["att-1"] });
    expect(res.statusCode).toBe(413);
    expect(bytes.open).not.toHaveBeenCalled();
    expect(db.receiptCreate).not.toHaveBeenCalled();
  });

  it("answers the mailbox's failure when a file cannot be fetched, sending nothing", async () => {
    db.attachmentFindMany.mockResolvedValue(ROWS);
    bytes.fetch.mockResolvedValueOnce({ ok: false, status: 502, error: "Attachment fetch failed" });
    const res = await forward({ to: "a@x.example", attachmentIds: ["att-1", "att-2"] });
    expect(res.statusCode).toBe(422);
    expect(db.receiptCreate).not.toHaveBeenCalled();
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("rejects a malformed or too long attachment list", () => {
    for (const attachmentIds of [
      "att-1",
      [1],
      [""],
      Array.from({ length: 11 }, (_, i) => `a${i}`),
    ]) {
      expect(parseForwardBody({ to: "a@x.example", attachmentIds }).ok).toBe(false);
    }
  });
});
