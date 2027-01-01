/**
 * MAIL_V3 Phase A send paths (docs/design/redesign-2026-12/mail.md §12):
 *
 * A1 — POST /api/email/compose takes `linkedInboxAccountId` with the same rules
 *      and ownership guard as /send: an owned account sends from that account
 *      (the id rides into the provider options), a foreign id is 404 and
 *      nothing is sent, a non-id is 400, absent / "primary" is the exact call
 *      compose always made. Not flag-gated: it is a fix.
 * A3 — undo send: with MAIL_V3 open the send is held (202, nothing sent, no
 *      receipt yet) for the user's delay (default 10 s, 0 = at once); with it
 *      closed the user row is not even read for a delay and the send is
 *      immediate. A flushed hold sends the stored bytes from the stored
 *      account, and the receipt is opened then — at the actual send. The
 *      outbox routes cancel only the caller's own row, are 404 while closed,
 *      and the delay setting is validated (0–30 or null).
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireAuth, signToken } from "../auth.js";

const db = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(async () => ({})),
  linkedFindFirst: vi.fn(),
  heldCreate: vi.fn(),
  heldUpdateMany: vi.fn(),
  /** The Google connection; null = never connected, or removed. */
  tokenFindFirst: vi.fn(),
  heldFindUnique: vi.fn(),
  heldFindFirst: vi.fn(),
  heldUpdate: vi.fn(async () => ({})),
  outboxUpdateMany: vi.fn(async () => ({ count: 0 })),
  outboxFindFirst: vi.fn(async () => null),
  sentUpsert: vi.fn(async () => ({})),
  sentFindFirst: vi.fn(),
}));
const gmail = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  createEmailDraft: vi.fn(),
  getReplyHeaders: vi.fn(),
  markAsRead: vi.fn(),
  toggleReadGmail: vi.fn(),
  toggleStarGmail: vi.fn(),
  trashEmail: vi.fn(),
  untrashEmail: vi.fn(),
  archiveEmail: vi.fn(),
  unarchiveEmail: vi.fn(),
}));
const receipts = vi.hoisted(() => ({ open: vi.fn(async () => null) }));

vi.mock("../db.js", () => {
  const prisma = {
    user: { findUnique: db.userFindUnique, update: db.userUpdate },
    device: {
      findUnique: vi.fn(async () => ({
        id: "device-1",
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
    linkedInboxAccount: { findFirst: db.linkedFindFirst },
    userToken: { findFirst: db.tokenFindFirst },
    heldSend: {
      create: db.heldCreate,
      updateMany: db.heldUpdateMany,
      findUnique: db.heldFindUnique,
      findFirst: db.heldFindFirst,
      update: db.heldUpdate,
    },
    actionOutbox: { updateMany: db.outboxUpdateMany, findFirst: db.outboxFindFirst },
    sentMessage: { upsert: db.sentUpsert, findFirst: db.sentFindFirst },
    emailMessage: { findFirst: vi.fn(async () => null) },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/gmail.js", () => gmail);
// The files' own SQL runs in compose-files-pg.test.ts; here a row is what db holds.
vi.mock("../mail/held-files.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/held-files.js")>()),
  heldFileBytes: async () => 0,
  readHeldPieces: async () => {
    const { attachments, ...payload } = (await db.heldFindUnique()).payload;
    return {
      payload,
      attachments: attachments.map(
        (a: { filename: string; mimeType: string; contentBase64: string }) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          content: Buffer.from(a.contentBase64, "base64"),
        }),
      ),
    };
  },
}));
vi.mock("../mail/email-sync.js", () => ({ syncEmailByGmailId: vi.fn() }));
vi.mock("../analytics.js", () => ({ recordEvent: vi.fn() }));
vi.mock("../learning/contact-engagement.js", () => ({
  recordContactEngagement: vi.fn(async () => {}),
}));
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
vi.mock("../mail/send-receipt.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mail/send-receipt.js")>();
  return { ...actual, openSendReceipt: receipts.open };
});

const TOKEN = signToken({ userId: "user-1", email: "test@example.com" });
const MAIL = { to: "alice@example.com", subject: "Hi", body: "Hello" };
const BOUNDARY = "----mailv3test";

function multipart(fields: Record<string, string>) {
  const chunks: string[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
  }
  chunks.push(`--${BOUNDARY}--\r\n`);
  return {
    payload: Buffer.from(chunks.join("")),
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
  };
}

async function mutationsApp() {
  const { registerEmailMutationsRoutes } = await import("../routes/email-mutations.js");
  const app = Fastify();
  await app.register(registerEmailMutationsRoutes, { prefix: "/api/email" });
  return app;
}

async function send(payload: Record<string, unknown>) {
  const app = await mutationsApp();
  const res = await app.inject({
    method: "POST",
    url: "/api/email/send",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
  await app.close();
  return res;
}

async function compose(fields: Record<string, string>) {
  const app = await mutationsApp();
  const { payload, headers } = multipart(fields);
  const res = await app.inject({
    method: "POST",
    url: "/api/email/compose",
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
    payload,
  });
  await app.close();
  return res;
}

let storedDelay: number | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.MAIL_V3;
  delete process.env.ROLLOUT_COHORT_USER_IDS;
  storedDelay = null;
  db.userFindUnique.mockImplementation(async () => ({
    id: "user-1",
    email: "test@example.com",
    role: "USER",
    sessionsInvalidatedAt: null,
    sendDelaySeconds: storedDelay,
  }));
  gmail.sendEmail.mockResolvedValue({ success: true, messageId: "sent-1", threadId: "t-1" });
  db.linkedFindFirst.mockResolvedValue(null);
  db.tokenFindFirst.mockResolvedValue({ id: "token-1" });
  db.heldCreate.mockResolvedValue({ id: "held-1" });
});

afterEach(async () => {
  const { stopSendQueue } = await import("../mail/send-queue.js");
  stopSendQueue();
  delete process.env.MAIL_V3;
  delete process.env.ROLLOUT_COHORT_USER_IDS;
});

/** The user rows the delay lookup read (auth reads select role / epochs, not this). */
function delayReads() {
  return db.userFindUnique.mock.calls.filter(
    ([args]) => (args as { select?: Record<string, unknown> }).select?.sendDelaySeconds,
  );
}

describe("A1 — /compose sends from the account the user picked", () => {
  it("absent or 'primary' is the exact call compose always made", async () => {
    for (const extra of [{}, { linkedInboxAccountId: "primary" }]) {
      gmail.sendEmail.mockClear();
      const res = await compose({ ...MAIL, ...extra });
      expect(res.statusCode).toBe(200);
      expect(gmail.sendEmail.mock.calls[0]).toEqual([
        "user-1",
        "alice@example.com",
        "Hi",
        "Hello",
        [],
        undefined,
      ]);
    }
    expect(db.linkedFindFirst).not.toHaveBeenCalled();
  });

  it("an owned linked account sends from that account, and 'waiting on' records it there", async () => {
    db.linkedFindFirst.mockResolvedValue({ id: "li-1", provider: "GOOGLE" });
    const res = await compose({ ...MAIL, linkedInboxAccountId: "li-1" });
    expect(res.statusCode).toBe(200);
    expect(db.linkedFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "li-1", userId: "user-1" } }),
    );
    expect(gmail.sendEmail).toHaveBeenCalledWith("user-1", "alice@example.com", "Hi", "Hello", [], {
      linkedInboxAccountId: "li-1",
    });
    expect(db.sentUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ inbox: "li-1" }) }),
    );
  });

  it("another user's account is 404 and nothing is sent — never a silent primary send", async () => {
    db.linkedFindFirst.mockResolvedValue(null);
    const res = await compose({ ...MAIL, linkedInboxAccountId: "li-foreign" });
    expect(res.statusCode).toBe(404);
    expect(gmail.sendEmail).not.toHaveBeenCalled();
  });

  it("a value that is not an id is 400", async () => {
    const res = await compose({ ...MAIL, linkedInboxAccountId: "x".repeat(200) });
    expect(res.statusCode).toBe(400);
    expect(gmail.sendEmail).not.toHaveBeenCalled();
  });
});

describe("the main account without Google connected", () => {
  beforeEach(() => {
    db.tokenFindFirst.mockResolvedValue(null);
  });

  for (const [when, delay] of [
    ["with time to undo", 10],
    ["without time to undo", 0],
  ] as const) {
    it(`${when}: /send and /compose refuse at once, in words, and nothing is held or sent`, async () => {
      process.env.MAIL_V3 = "true";
      storedDelay = delay;
      for (const res of [await send(MAIL), await compose({ ...MAIL })]) {
        expect(res.statusCode).toBe(501);
        expect(res.json()).toMatchObject({ code: "SENDER_NOT_CONNECTED" });
        expect(res.json().error).toContain("Nothing was sent");
        expect(res.json().error).not.toMatch(/reconnect/i);
      }
      expect(db.heldCreate).not.toHaveBeenCalled();
      expect(gmail.sendEmail).not.toHaveBeenCalled();
    });
  }

  it("asks only for the caller's own connection", async () => {
    await send(MAIL);
    expect(db.tokenFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", provider: "google" } }),
    );
  });

  it("another connected account still sends", async () => {
    process.env.MAIL_V3 = "true";
    db.linkedFindFirst.mockResolvedValue({ id: "li-1", provider: "OUTLOOK" });
    const res = await compose({ ...MAIL, linkedInboxAccountId: "li-1" });
    expect(res.statusCode).toBe(202);
  });
});

describe("A3 — undo send on the mail routes", () => {
  it("MAIL_V3 closed: sends at once and never reads a delay", async () => {
    const res = await send(MAIL);
    expect(res.statusCode).toBe(200);
    expect(gmail.sendEmail).toHaveBeenCalledTimes(1);
    expect(db.heldCreate).not.toHaveBeenCalled();
    expect(delayReads()).toHaveLength(0);
  });

  it("cohort mode, user outside the cohort: unchanged", async () => {
    process.env.MAIL_V3 = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    const res = await send(MAIL);
    expect(res.statusCode).toBe(200);
    expect(db.heldCreate).not.toHaveBeenCalled();
  });

  it("MAIL_V3 open, no stored delay: held 10 s — 202, nothing sent, no receipt yet", async () => {
    process.env.MAIL_V3 = "true";
    const res = await send({ ...MAIL, linkedInboxAccountId: null });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ held: true, outboxId: "held-1", delaySeconds: 10 });
    expect(gmail.sendEmail).not.toHaveBeenCalled();
    expect(receipts.open).not.toHaveBeenCalled();
    expect(db.heldCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user-1",
          kind: "send",
          linkedInboxAccountId: null,
          status: "HELD",
          payload: { ...MAIL, originalEmailId: null },
        }),
      }),
    );
  });

  it("a held send keeps the picked account end to end", async () => {
    process.env.MAIL_V3 = "true";
    storedDelay = 5;
    db.linkedFindFirst.mockResolvedValue({ id: "li-1", provider: "GOOGLE" });
    const res = await send({ ...MAIL, linkedInboxAccountId: "li-1" });
    expect(res.statusCode).toBe(202);
    expect(res.json().delaySeconds).toBe(5);
    expect(db.heldCreate.mock.calls[0][0].data.linkedInboxAccountId).toBe("li-1");
  });

  it("a stored delay of 0 sends at once even with MAIL_V3 open", async () => {
    process.env.MAIL_V3 = "true";
    storedDelay = 0;
    const res = await send(MAIL);
    expect(res.statusCode).toBe(200);
    expect(gmail.sendEmail).toHaveBeenCalledTimes(1);
    expect(db.heldCreate).not.toHaveBeenCalled();
  });

  it("/compose is held with its attachments too", async () => {
    process.env.MAIL_V3 = "on";
    const res = await compose(MAIL);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ held: true, attachedCount: 0 });
    expect(db.heldCreate.mock.calls[0][0].data).toMatchObject({
      kind: "compose",
      payload: { ...MAIL, attachments: [] },
    });
    expect(gmail.sendEmail).not.toHaveBeenCalled();
  });
});

describe("PEOPLE_HOME — a reminder joins the conversation it follows", () => {
  const FOLLOW = { ...MAIL, subject: "Re: Hi", linkedInboxAccountId: "primary" };
  const threading = { threadId: "t-9", inReplyTo: "<m9@x>", references: "<m1@x> <m9@x>" };
  beforeEach(() => {
    process.env.UNIFIED_HOME = "true";
    process.env.SHELL_V3 = "true";
    process.env.PEOPLE_HOME = "true";
    db.sentFindFirst.mockReset().mockResolvedValue({
      gmailId: "gm-9",
      threadId: "t-9",
      inbox: "primary",
    });
    gmail.getReplyHeaders.mockResolvedValue({ messageId: "<m9@x>", references: "<m1@x>" });
    gmail.sendEmail.mockResolvedValue({ success: true, messageId: "gm-10", threadId: "t-9" });
  });
  afterEach(() => {
    delete process.env.UNIFIED_HOME;
    delete process.env.SHELL_V3;
    delete process.env.PEOPLE_HOME;
  });

  it("threads on the caller's own sent mail", async () => {
    const res = await send({ ...FOLLOW, followUpGmailId: "gm-9" });
    expect(res.statusCode).toBe(200);
    expect(db.sentFindFirst.mock.calls[0][0].where).toEqual({ userId: "user-1", gmailId: "gm-9" });
    expect(gmail.sendEmail.mock.calls.at(-1)?.at(-1)).toMatchObject(threading);
  });
  it("is kept through the undo hold", async () => {
    process.env.MAIL_V3 = "true";
    expect((await send({ ...FOLLOW, followUpGmailId: "gm-9" })).statusCode).toBe(202);
    const payload = db.heldCreate.mock.calls.at(-1)?.[0].data.payload;
    expect(payload.followUpGmailId).toBe("gm-9");
    const { flushHeldSend } = await import("../mail/send-queue.js");
    db.heldUpdateMany.mockResolvedValue({ count: 1 });
    db.heldFindUnique.mockResolvedValue({
      userId: "user-1",
      kind: "send",
      linkedInboxAccountId: null,
      payload,
    });
    expect(await flushHeldSend("held-1", { force: true })).toBe("sent");
    expect(gmail.sendEmail.mock.calls.at(-1)?.at(-1)).toMatchObject(threading);
  });
  it("sends nothing for a mail that is not theirs, and ignores the field while closed", async () => {
    db.sentFindFirst.mockResolvedValue(null);
    gmail.sendEmail.mockClear();
    expect((await send({ ...FOLLOW, followUpGmailId: "gm-other" })).statusCode).toBe(404);
    expect(gmail.sendEmail).not.toHaveBeenCalled();
    delete process.env.PEOPLE_HOME;
    db.sentFindFirst.mockClear();
    expect((await send({ ...FOLLOW, followUpGmailId: "gm-9" })).statusCode).toBe(200);
    expect(db.sentFindFirst).not.toHaveBeenCalled();
    // The very call a send without the field makes: nothing threaded.
    const ignored = gmail.sendEmail.mock.calls.at(-1);
    expect((await send(FOLLOW)).statusCode).toBe(200);
    expect(gmail.sendEmail).toHaveBeenCalledTimes(2);
    expect(ignored).toEqual(gmail.sendEmail.mock.calls.at(-1));
  });
});

describe("A3 — the flush sends the stored bytes and writes the receipt then", () => {
  it("a send of unknown outcome is settled as OUTCOME_UNKNOWN, not as a failure", async () => {
    const { flushHeldSend } = await import("../mail/send-queue.js");
    const { SendOutcomeUnknownError } = await import("../mail/providers/send-outcome-unknown.js");
    db.heldUpdateMany.mockResolvedValue({ count: 1 });
    db.heldFindUnique.mockResolvedValue({
      userId: "user-1",
      kind: "send",
      linkedInboxAccountId: null,
      payload: { ...MAIL, originalEmailId: null },
    });
    gmail.sendEmail.mockRejectedValueOnce(new SendOutcomeUnknownError());
    await flushHeldSend("held-1", { force: true });
    expect(gmail.sendEmail).toHaveBeenCalledTimes(1);
    expect(db.heldUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED", errorCode: "OUTCOME_UNKNOWN" }),
      }),
    );
  });

  it("claims HELD→SENDING, sends from the stored account, settles SENT, drops the payload", async () => {
    const { flushHeldSend } = await import("../mail/send-queue.js");
    db.heldUpdateMany.mockResolvedValue({ count: 1 });
    db.heldFindUnique.mockResolvedValue({
      userId: "user-1",
      kind: "send",
      linkedInboxAccountId: "li-1",
      payload: { ...MAIL, originalEmailId: null },
    });
    db.linkedFindFirst.mockResolvedValue({ id: "li-1", provider: "GOOGLE" });
    expect(await flushHeldSend("held-1", { force: true })).toBe("sent");
    expect(db.heldUpdateMany).toHaveBeenCalledWith({
      where: { id: "held-1", status: "HELD" },
      data: { status: "SENDING" },
    });
    // The receipt (floor) is opened at the actual send, over the stored bytes.
    expect(receipts.open).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", route: "send", ...MAIL, inbox: "li-1" }),
    );
    expect(gmail.sendEmail).toHaveBeenCalledWith("user-1", "alice@example.com", "Hi", "Hello", [], {
      linkedInboxAccountId: "li-1",
    });
    expect(db.heldUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "held-1" },
        data: expect.objectContaining({ status: "SENT", errorCode: null }),
      }),
    );
  });

  it("a held /compose sends its stored files and Cc, and the receipt covers the files", async () => {
    const { flushHeldSend } = await import("../mail/send-queue.js");
    const { digestAttachment } = await import("../mail/attachment-digest.js");
    const file = { filename: "a.pdf", mimeType: "application/pdf", content: Buffer.from("PDF") };
    db.heldUpdateMany.mockResolvedValue({ count: 1 });
    db.heldFindUnique.mockResolvedValue({
      userId: "user-1",
      kind: "compose",
      linkedInboxAccountId: null,
      payload: {
        ...MAIL,
        cc: ["bob@example.com"],
        attachments: [
          {
            filename: "a.pdf",
            mimeType: "application/pdf",
            contentBase64: file.content.toString("base64"),
          },
        ],
      },
    });
    expect(await flushHeldSend("held-1", { force: true })).toBe("sent");
    expect(receipts.open).toHaveBeenCalledWith(
      expect.objectContaining({
        route: "compose",
        ...MAIL,
        cc: ["bob@example.com"],
        attachments: [digestAttachment(file)],
        inbox: "primary",
      }),
    );
    expect(gmail.sendEmail).toHaveBeenCalledWith(
      "user-1",
      "alice@example.com",
      "Hi",
      "Hello",
      [file],
      {
        cc: ["bob@example.com"],
      },
    );
  });

  it("an account unlinked during the hold fails the send instead of using the primary", async () => {
    const { flushHeldSend } = await import("../mail/send-queue.js");
    db.heldUpdateMany.mockResolvedValue({ count: 1 });
    db.heldFindUnique.mockResolvedValue({
      userId: "user-1",
      kind: "send",
      linkedInboxAccountId: "li-gone",
      payload: { ...MAIL, originalEmailId: null },
    });
    db.linkedFindFirst.mockResolvedValue(null);
    expect(await flushHeldSend("held-1", { force: true })).toBe("failed");
    expect(gmail.sendEmail).not.toHaveBeenCalled();
    expect(db.heldUpdate.mock.calls[0][0].data).toMatchObject({
      status: "FAILED",
      errorCode: "INBOX_UNLINKED",
    });
  });

  it("a row someone else already claimed (cancel, another instance) is skipped", async () => {
    const { flushHeldSend } = await import("../mail/send-queue.js");
    db.heldUpdateMany.mockResolvedValue({ count: 0 });
    expect(await flushHeldSend("held-1")).toBe("skipped");
    expect(gmail.sendEmail).not.toHaveBeenCalled();
  });
});

async function outboxApp() {
  const { registerEmailOutboxRoutes } = await import("../routes/email-outbox.js");
  const app = Fastify();
  await app.register(
    async (instance) => {
      instance.addHook("preHandler", requireAuth);
      registerEmailOutboxRoutes(instance);
    },
    { prefix: "/api/email" },
  );
  return app;
}

async function outbox(method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) {
  const app = await outboxApp();
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
  await app.close();
  return res;
}

describe("A3 — outbox routes", () => {
  it("are the default 404 while MAIL_V3 is closed", async () => {
    const res = await outbox("POST", "/api/email/outbox/held-1/cancel");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "Not Found" });
    expect(db.heldUpdateMany).not.toHaveBeenCalled();
  });

  it("cancel claims only the caller's HELD row", async () => {
    process.env.MAIL_V3 = "true";
    db.heldUpdateMany.mockResolvedValue({ count: 1 });
    const res = await outbox("POST", "/api/email/outbox/held-1/cancel");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cancelled: true, outboxId: "held-1" });
    expect(db.heldUpdateMany.mock.calls[0][0].where).toEqual({
      id: "held-1",
      userId: "user-1",
      status: "HELD",
    });
  });

  it("another user's (or no) row is 404; one already sent is 409", async () => {
    process.env.MAIL_V3 = "true";
    db.heldUpdateMany.mockResolvedValue({ count: 0 });
    db.heldFindFirst.mockResolvedValue(null);
    expect((await outbox("POST", "/api/email/outbox/held-x/cancel")).statusCode).toBe(404);
    db.heldFindFirst.mockResolvedValue({ status: "SENT" });
    const late = await outbox("POST", "/api/email/outbox/held-1/cancel");
    expect(late.statusCode).toBe(409);
    expect(late.json().status).toBe("SENT");
  });

  it("a held chat send is cancelled by its outbox id: dead-lettered, the approval withdrawn", async () => {
    process.env.MAIL_V3 = "true";
    db.heldUpdateMany.mockResolvedValue({ count: 0 });
    db.heldFindFirst.mockResolvedValue(null);
    db.outboxUpdateMany.mockResolvedValueOnce({ count: 1 });
    const { db: prismaDb } = (await import("../db.js")) as unknown as {
      db: Record<string, Record<string, unknown>>;
    };
    prismaDb.actionOutbox.findUnique = vi.fn(async () => ({ pendingActionId: "pa-1" }));
    const paUpdate = vi.fn(async () => ({ count: 1 }));
    prismaDb.pendingAction = { updateMany: paUpdate };
    const res = await outbox("POST", "/api/email/outbox/ob-1/cancel");
    expect(res.statusCode).toBe(200);
    expect(db.outboxUpdateMany.mock.calls[0][0]).toMatchObject({
      where: {
        id: "ob-1",
        userId: "user-1",
        toolName: "send_email",
        status: "QUEUED",
        attempts: 0,
      },
      data: { status: "DEAD" },
    });
    expect(paUpdate).toHaveBeenCalledWith({
      where: { id: "pa-1", userId: "user-1" },
      data: { status: "REJECTED", result: "Cancelled before sending" },
    });
  });

  it("send-settings: 0–30 or null, anything else 400", async () => {
    process.env.MAIL_V3 = "true";
    const ok = await outbox("PATCH", "/api/email/send-settings", { sendDelaySeconds: 20 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ sendDelaySeconds: 20, stored: 20, maxSeconds: 30 });
    expect(db.userUpdate).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { sendDelaySeconds: 20 },
    });
    const reset = await outbox("PATCH", "/api/email/send-settings", { sendDelaySeconds: null });
    expect(reset.json()).toMatchObject({ sendDelaySeconds: 10, stored: null });
    for (const bad of [31, -1, 2.5]) {
      const res = await outbox("PATCH", "/api/email/send-settings", { sendDelaySeconds: bad });
      expect(res.statusCode).toBe(400);
    }
    const strBad = await outbox("PATCH", "/api/email/send-settings", { sendDelaySeconds: "5" });
    expect(strBad.statusCode).toBe(400);
  });
});

describe("delay rules", () => {
  it("effectiveSendDelaySeconds: 0 closed, 10 default, clamped stored value", async () => {
    const { effectiveSendDelaySeconds, parseSendDelaySeconds } = await import(
      "../mail/send-queue.js"
    );
    expect(effectiveSendDelaySeconds("user-1", 20)).toBe(0);
    process.env.MAIL_V3 = "true";
    expect(effectiveSendDelaySeconds("user-1", null)).toBe(10);
    expect(effectiveSendDelaySeconds("user-1", 0)).toBe(0);
    expect(effectiveSendDelaySeconds("user-1", 99)).toBe(30);
    expect(parseSendDelaySeconds(30)).toBe(30);
    expect(parseSendDelaySeconds(null)).toBeNull();
    expect(parseSendDelaySeconds(31)).toBeUndefined();
    expect(parseSendDelaySeconds("3")).toBeUndefined();
  });
});
