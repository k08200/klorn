/**
 * Attachments on the deterministic floor (COMPOSE_V2 — mobile stage 2b-3).
 *
 * - sendEmailPayloadHash covers attached files (name, type, sha256, size) only
 *   when a send has them: every hash without files is byte-identical to before,
 *   file order is cosmetic, and any byte change flips it.
 * - POST /compose takes cc / bcc (JSON lists), inReplyToEmailId and
 *   confirmedHash; refuses them while COMPOSE_V2 is closed; refuses a hash that
 *   differs from the bytes received (409, nothing sent); and writes a receipt
 *   covering the files under MANUAL_SEND_RECEIPTS_ENABLED, before the send.
 */

import crypto from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";
import { digestAttachment, safeAttachmentFilename } from "../mail/attachment-digest.js";

const order = vi.hoisted(() => [] as string[]);
const { sendEmailMock } = vi.hoisted(() => ({ sendEmailMock: vi.fn() }));
const db = vi.hoisted(() => ({
  receiptCreate: vi.fn(),
  receiptUpdateMany: vi.fn(),
  emailFindFirst: vi.fn(),
}));

vi.mock("../mail/imap-poll-now.js", () => ({
  pollImapMailboxesNow: vi.fn(async () => ({ mailboxes: 0, inserted: 0, failure: null })),
}));
vi.mock("../mail/gmail.js", () => ({
  sendEmail: sendEmailMock,
  archiveEmail: vi.fn(),
  toggleReadGmail: vi.fn(),
  toggleStarGmail: vi.fn(),
  trashEmail: vi.fn(),
  unarchiveEmail: vi.fn(),
  untrashEmail: vi.fn(),
}));
vi.mock("../mail/email-sync.js", () => ({ syncEmailByGmailId: vi.fn() }));
vi.mock("../mail/sent-messages.js", () => ({ recordSentMessage: vi.fn(async () => true) }));
vi.mock("../learning/contact-engagement.js", () => ({
  recordContactEngagement: vi.fn(async () => {}),
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: vi.fn(async () => {}),
  requireOwnSend: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../db.js", () => {
  const prisma = {
    // Google is connected.
    userToken: { findFirst: async () => ({ id: "google" }) },
    user: { findUnique: vi.fn(async () => ({ id: "user-1", sessionsInvalidatedAt: null })) },
    device: {
      findUnique: vi.fn(async () => ({ id: "auth-device", userId: "user-1" })),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
    emailMessage: { findFirst: db.emailFindFirst },
    sendReceipt: { create: db.receiptCreate, updateMany: db.receiptUpdateMany },
  };
  return { prisma, db: prisma };
});

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const BOUNDARY = "----klornattachtest";

type Part =
  | { name: string; value: string }
  | { name: string; filename: string; contentType: string; content: Buffer };

function multipart(parts: Part[]) {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${BOUNDARY}\r\n`));
    if ("value" in part) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${part.name}"\r\n\r\n`));
      chunks.push(Buffer.from(part.value));
    } else {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.contentType}\r\n\r\n`,
        ),
      );
      chunks.push(part.content);
    }
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: {
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
      authorization: `Bearer ${TOKEN}`,
    },
  };
}

async function compose(parts: Part[]) {
  const { registerEmailMutationsRoutes } = await import("../routes/email-mutations.js");
  const app = Fastify();
  await app.register(async (instance) => {
    await registerEmailMutationsRoutes(instance);
  });
  const res = await app.inject({ method: "POST", url: "/compose", ...multipart(parts) });
  await app.close();
  return res;
}

const PDF = Buffer.from("%PDF-1.7 계약서");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const BASE = [
  { name: "to", value: "alice@example.com" },
  { name: "subject", value: "계약서" },
  { name: "body", value: "첨부합니다." },
];
const FILES: Part[] = [
  { name: "files", filename: "계약서.pdf", contentType: "application/pdf", content: PDF },
  { name: "files", filename: "sign.png", contentType: "IMAGE/PNG; x=1", content: PNG },
];
const DIGESTS = [
  { name: "계약서.pdf", type: "application/pdf", sha256: sha(PDF), size: PDF.length },
  { name: "sign.png", type: "image/png", sha256: sha(PNG), size: PNG.length },
];

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  vi.stubEnv("COMPOSE_V2_ENABLED", "true");
  vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "false");
  db.emailFindFirst.mockResolvedValue(null);
  db.receiptCreate.mockImplementation(async () => {
    order.push("receipt");
    return { id: "rcpt-1" };
  });
  db.receiptUpdateMany.mockResolvedValue({ count: 1 });
  sendEmailMock.mockImplementation(async () => {
    order.push("send");
    return { success: true, messageId: "msg-1", threadId: "t-1" };
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("sendEmailPayloadHash with attachments", () => {
  const msg = { to: "a@x.example", subject: "S", body: "B" };

  it("is byte-identical to before when there are none", () => {
    const v1 = crypto
      .createHash("sha256")
      .update(JSON.stringify({ v: "v1", action: "send_email", ...msg }))
      .digest("hex");
    expect(sendEmailPayloadHash(msg)).toBe(v1);
    expect(sendEmailPayloadHash({ ...msg, attachments: [] })).toBe(v1);
  });

  it("ignores file order and changes with any byte, name or type", () => {
    const hash = sendEmailPayloadHash({ ...msg, attachments: DIGESTS });
    expect(sendEmailPayloadHash({ ...msg, attachments: [...DIGESTS].reverse() })).toBe(hash);
    expect(sendEmailPayloadHash(msg)).not.toBe(hash);
    const changed = (patch: Partial<(typeof DIGESTS)[number]>) =>
      sendEmailPayloadHash({ ...msg, attachments: [{ ...DIGESTS[0], ...patch }, DIGESTS[1]] });
    expect(changed({ sha256: sha(Buffer.from("other")) })).not.toBe(hash);
    expect(changed({ name: "계약서 v2.pdf" })).not.toBe(hash);
    expect(changed({ type: "application/octet-stream" })).not.toBe(hash);
  });

  it("hashes NFD and NFC file names the same", () => {
    const nfd = { ...DIGESTS[0], name: DIGESTS[0].name.normalize("NFD") };
    expect(sendEmailPayloadHash({ ...msg, attachments: [nfd] })).toBe(
      sendEmailPayloadHash({ ...msg, attachments: [DIGESTS[0]] }),
    );
  });

  it("digests a file the way the device must", () => {
    expect(
      digestAttachment({ filename: "a.pdf", mimeType: "application/pdf", content: PDF }),
    ).toEqual({ name: "a.pdf", type: "application/pdf", sha256: sha(PDF), size: PDF.length });
    expect(safeAttachmentFilename(' a"b\r\n.pdf ')).toBe("a_b__.pdf");
    expect(safeAttachmentFilename("  ")).toBe("attachment");
  });
});

describe("POST /api/email/compose (COMPOSE_V2)", () => {
  it("sends Cc / Bcc and the files, and a matching confirmedHash passes", async () => {
    const hash = sendEmailPayloadHash({
      to: "alice@example.com",
      subject: "계약서",
      body: "첨부합니다.",
      cc: ["bob@example.com"],
      bcc: ["carol@example.com"],
      attachments: DIGESTS,
    });
    const res = await compose([
      ...BASE,
      { name: "cc", value: JSON.stringify(["bob@example.com"]) },
      { name: "bcc", value: JSON.stringify(["carol@example.com"]) },
      { name: "confirmedHash", value: hash },
      ...FILES,
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, attachedCount: 2 });
    const [, to, , , attachments, options] = sendEmailMock.mock.calls[0];
    expect(to).toBe("alice@example.com");
    expect(attachments.map((a: { filename: string }) => a.filename)).toEqual([
      "계약서.pdf",
      "sign.png",
    ]);
    expect(options).toEqual({ cc: ["bob@example.com"], bcc: ["carol@example.com"] });
    // Receipts flag off: nothing written, as /send.
    expect(db.receiptCreate).not.toHaveBeenCalled();
  });

  it("refuses a confirmedHash that does not match the files received, sending nothing", async () => {
    const hash = sendEmailPayloadHash({
      to: "alice@example.com",
      subject: "계약서",
      body: "첨부합니다.",
      attachments: [DIGESTS[0]],
    });
    const res = await compose([...BASE, { name: "confirmedHash", value: hash }, ...FILES]);
    expect(res.statusCode).toBe(409);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(db.receiptCreate).not.toHaveBeenCalled();
  });

  it("writes a receipt covering the files before the send when receipts are on", async () => {
    vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "true");
    const res = await compose([...BASE, ...FILES]);
    expect(res.statusCode).toBe(200);
    expect(order).toEqual(["receipt", "send"]);
    const hash = sendEmailPayloadHash({
      to: "alice@example.com",
      subject: "계약서",
      body: "첨부합니다.",
      attachments: DIGESTS,
    });
    expect(db.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ route: "compose", payloadHash: hash, inbox: "primary" }),
      }),
    );
    expect(res.json()).toMatchObject({ receipt: { id: "rcpt-1", payloadHash: hash } });
    expect(db.receiptUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT" }) }),
    );
  });

  it("refuses with 503 when the receipt cannot be written, sending nothing", async () => {
    vi.stubEnv("MANUAL_SEND_RECEIPTS_ENABLED", "true");
    db.receiptCreate.mockRejectedValue(new Error("db down"));
    const res = await compose([...BASE, ...FILES]);
    expect(res.statusCode).toBe(503);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("refuses the v2 fields while COMPOSE_V2 is closed, never dropping them", async () => {
    vi.stubEnv("COMPOSE_V2_ENABLED", "false");
    for (const extra of [
      { name: "cc", value: JSON.stringify(["bob@example.com"]) },
      { name: "inReplyToEmailId", value: "email-1" },
      { name: "confirmedHash", value: "a".repeat(64) },
    ]) {
      const res = await compose([...BASE, extra]);
      expect(res.statusCode).toBe(400);
    }
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed cc list and a malformed hash with 400", async () => {
    for (const extra of [
      { name: "cc", value: "bob@example.com" },
      { name: "bcc", value: "{}" },
      { name: "confirmedHash", value: "nothex" },
    ]) {
      const res = await compose([...BASE, extra]);
      expect(res.statusCode).toBe(400);
    }
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("is a 404 for an answered mail that is not the caller's", async () => {
    db.emailFindFirst.mockResolvedValue(null);
    const res = await compose([...BASE, { name: "inReplyToEmailId", value: "email-x" }]);
    expect(res.statusCode).toBe(404);
    expect(db.emailFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "email-x", userId: "user-1" } }),
    );
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("without any v2 field, sends exactly as before", async () => {
    const res = await compose([...BASE, FILES[0]]);
    expect(res.statusCode).toBe(200);
    expect(sendEmailMock.mock.calls[0][5]).toBeUndefined();
    expect(db.emailFindFirst).not.toHaveBeenCalled();
  });
});
