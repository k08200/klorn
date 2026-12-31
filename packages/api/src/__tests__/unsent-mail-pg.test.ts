import { randomUUID } from "node:crypto";
import type { UnsentMail } from "@klorn/contract";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

// A mail that could not be sent stays, on real Postgres and with the real
// routes. The account has no Google connection, so every held mail is refused.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const push = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../notify/push.js", async (original) => ({
  ...(await original<object>()),
  sendPushNotification: push,
}));

const { prisma } = await import("../db.js");
const queue = await import("../mail/send-queue.js");
const { purgeUnsentMail } = await import("../mail/unsent-mail.js");
const describePg = url ? describe : describe.skip;
// It works off every held mail in the database.
lockHeldSends(url, "alone");
const DAY = 86_400_000;
const SECRET = "the words I wrote";
const TO = "alice@example.com";
const FILE = "bytes of the file";
const COMPOSE = {
  to: TO,
  cc: ["bob@example.com"],
  subject: "Offer",
  body: SECRET,
  attachments: [
    {
      filename: "offer.pdf",
      mimeType: "application/pdf",
      contentBase64: Buffer.from(FILE).toString("base64"),
    },
  ],
};

describePg("a mail that could not be sent", () => {
  let app: FastifyInstance;
  let userId = "";
  let token = "";
  let other = "";
  const users: string[] = [];

  const person = async () => {
    const { registerDevice, signToken } = await import("../auth.js");
    const email = `unsent-${randomUUID()}@test.local`;
    const { id } = await prisma.user.create({ data: { email } });
    const signed = signToken({ userId: id, email });
    await registerDevice(id, signed, { deviceType: "web" });
    users.push(id);
    return { id, token: signed };
  };
  const call = (method: "GET" | "DELETE", path: string, as = token) =>
    app.inject({ method, url: path, headers: { authorization: `Bearer ${as}` } });
  const list = async (): Promise<UnsentMail[]> =>
    (await call("GET", "/api/email/unsent")).json().mails;
  const hold = async (kind: string, payload: object, more: object = {}) =>
    (
      await prisma.heldSend.create({
        data: { userId, kind, payload, sendAt: new Date(Date.now() - 1_000), ...more },
      })
    ).id;
  const row = (id: string) => prisma.heldSend.findUniqueOrThrow({ where: { id } });
  const notices = () => prisma.notification.findMany({ where: { userId } });
  const cutOff = async (payload: object = COMPOSE) => {
    const id = await hold("compose", payload, { status: "SENDING" });
    await prisma.$executeRaw`
      UPDATE "HeldSend" SET "updatedAt" = now() - interval '1 hour' WHERE id = ${id}`;
    await queue.settleStaleSending(new Date());
    return id;
  };

  beforeAll(async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    app = Fastify();
    await app.register((await import("../routes/auth.js")).authRoutes, { prefix: "/api/auth" });
    await app.register((await import("../routes/email.js")).emailRoutes, { prefix: "/api/email" });
    await (await import("../routes/core.js")).registerCoreRoutes(app);
  });
  beforeEach(async () => {
    vi.stubEnv("MAIL_V3", "true");
    vi.stubEnv("FAILED_SEND_KEPT_ENABLED", "on");
    push.mockClear();
    ({ id: userId, token } = await person());
    ({ token: other } = await person());
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    queue.stopSendQueue();
    await app.close();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
    vi.unstubAllGlobals();
  });

  it("keeps recipients, subject, text and the names of its files, not the files", async () => {
    const id = await hold("compose", COMPOSE);
    expect(await queue.flushHeldSend(id)).toBe("failed");
    expect(await list()).toMatchObject([
      {
        id,
        state: "not_sent",
        kind: "compose",
        fromInboxId: null,
        to: TO,
        cc: ["bob@example.com"],
        bcc: [],
        subject: "Offer",
        body: SECRET,
        note: null,
        files: [{ name: "offer.pdf" }],
      },
    ]);
    const stored = JSON.stringify((await row(id)).payload);
    expect(stored).not.toContain(COMPOSE.attachments[0].contentBase64);
    expect(stored).not.toContain("contentBase64");
  });

  it("is never sent again by itself", async () => {
    const id = await hold("compose", COMPOSE);
    await queue.flushHeldSend(id);
    const before = await row(id);
    await queue.flushDueHeldSends();
    await queue.renewHeldOnBoot();
    await queue.settleStaleSending(new Date());
    expect(await queue.flushHeldSend(id, { force: true })).not.toBe("sent");
    expect(await row(id)).toEqual(before);
  });

  it("shows a reply with the recipient and subject of the mail it answers", async () => {
    const mail = await prisma.emailMessage.create({
      data: {
        userId,
        gmailId: randomUUID(),
        from: `Alice <${TO}>`,
        to: "me@test.local",
        subject: "Question",
        receivedAt: new Date(),
      },
    });
    await queue.flushHeldSend(await hold("reply", { emailId: mail.id, body: SECRET }));
    const [kept] = await list();
    expect(kept).toMatchObject({
      kind: "reply",
      subject: "Re: Question",
      body: SECRET,
      answersEmailId: mail.id,
    });
    expect(kept.to).toContain(TO);
  });

  it("shows a forward with the person's own words apart", async () => {
    const id = await hold("forward", {
      mail: { id: "mail-1", gmailId: "g-1" },
      request: { gmailId: "g-1", to: TO, note: "See below", cc: [], bcc: [], attachmentIds: [] },
      subject: "Fwd: Question",
      body: "See below\n\nthe forwarded mail",
      attachments: [],
      attachmentCount: 0,
      bindContent: false,
      fileBytes: 0,
    });
    await queue.flushHeldSend(id);
    expect(await list()).toMatchObject([
      {
        kind: "forward",
        to: TO,
        subject: "Fwd: Question",
        note: "See below",
        body: "See below\n\nthe forwarded mail",
        answersEmailId: "mail-1",
        files: [],
      },
    ]);
  });

  it("tells the client whether the switch is open to this person", async () => {
    const kept = async () => (await call("GET", "/api/auth/me")).json().user.failedSendKept;
    expect(await kept()).toBe(true);
    vi.stubEnv("FAILED_SEND_KEPT_ENABLED", "");
    expect(await kept()).toBe(false);
  });

  it("says unconfirmed, not unsent, when no answer came", async () => {
    const id = await cutOff();
    expect(await list()).toMatchObject([
      { id, state: "unconfirmed", reason: "OUTCOME_UNKNOWN", body: SECRET },
    ]);
    expect(JSON.stringify((await row(id)).payload)).not.toContain("contentBase64");
    expect((await notices())[0]?.message).toContain("Sent folder");
  });

  it("tells the person once, without the text or an address", async () => {
    const id = await hold("compose", COMPOSE);
    await queue.flushHeldSend(id);
    const { tellUnsent } = await import("../mail/unsent-mail.js");
    await tellUnsent(userId, id, "REFUSED");
    const told = await notices();
    expect(told).toHaveLength(1);
    expect(push).toHaveBeenCalledTimes(1);
    const words = JSON.stringify([told, push.mock.calls]);
    for (const secret of [SECRET, TO, "Offer", "offer.pdf"]) expect(words).not.toContain(secret);
  });

  it("is discarded by its owner only: text and notice go", async () => {
    const id = await hold("compose", COMPOSE);
    await queue.flushHeldSend(id);
    expect((await call("DELETE", `/api/email/unsent/${id}`, other)).statusCode).toBe(404);
    expect((await call("GET", "/api/email/unsent", other)).json()).toEqual({ mails: [] });
    expect(await list()).toHaveLength(1);
    expect((await call("DELETE", `/api/email/unsent/${id}`)).statusCode).toBe(204);
    expect((await row(id)).payload).toBeNull();
    expect(await notices()).toEqual([]);
    expect(await list()).toEqual([]);
    expect((await call("DELETE", `/api/email/unsent/${id}`)).statusCode).toBe(404);
  });

  it("does not touch a mail that is still held", async () => {
    const id = await hold("compose", COMPOSE, { sendAt: new Date(Date.now() + DAY) });
    expect((await call("DELETE", `/api/email/unsent/${id}`)).statusCode).toBe(404);
    expect((await row(id)).payload).not.toBeNull();
    expect(await list()).toEqual([]);
  });

  it("deletes the text after 30 days, also once the switch is off", async () => {
    const id = await hold("compose", COMPOSE);
    await queue.flushHeldSend(id);
    const { sendAt } = await row(id);
    await purgeUnsentMail(new Date(sendAt.getTime() + 30 * DAY - 1_000));
    expect((await row(id)).payload).not.toBeNull();
    vi.stubEnv("FAILED_SEND_KEPT_ENABLED", "");
    await purgeUnsentMail(new Date(sendAt.getTime() + 30 * DAY + 1_000));
    expect((await row(id)).payload).toBeNull();
  });

  it("the running queue deletes old texts by itself", async () => {
    const id = await hold("compose", COMPOSE, {
      status: "FAILED",
      sendAt: new Date(Date.now() - 31 * DAY),
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      queue.startSendQueue();
      vi.advanceTimersByTime(30_000);
      vi.useRealTimers();
      await vi.waitFor(async () => expect((await row(id)).payload).toBeNull(), {
        timeout: 10_000,
        interval: 100,
      });
    } finally {
      vi.useRealTimers();
      queue.stopSendQueue();
    }
  });

  it("is in the data export, and goes with a data wipe and with the account", async () => {
    const id = await hold("compose", COMPOSE);
    await queue.flushHeldSend(id);
    const exported = (await call("GET", "/api/user/me/export")).json();
    expect(exported.unsentMails).toMatchObject([{ id, body: SECRET }]);

    const { purgeAllUserData } = await import("../user-deletion.js");
    await purgeAllUserData(userId);
    expect(await prisma.heldSend.count({ where: { userId } })).toBe(0);
    expect(await notices()).toEqual([]);

    ({ id: userId, token } = await person());
    await queue.flushHeldSend(await hold("compose", COMPOSE));
    expect(await prisma.heldSend.count({ where: { userId } })).toBe(1);
    await prisma.user.delete({ where: { id: userId } });
    expect(await prisma.heldSend.count({ where: { userId } })).toBe(0);
  });

  it("with the switch off nothing is kept, told or listed", async () => {
    vi.stubEnv("FAILED_SEND_KEPT_ENABLED", "");
    const failed = await hold("compose", COMPOSE);
    await queue.flushHeldSend(failed);
    const cut = await cutOff();
    for (const id of [failed, cut]) {
      expect(await row(id)).toMatchObject({ status: "FAILED", payload: null });
    }
    expect(await notices()).toEqual([]);
    expect((await call("GET", "/api/email/unsent")).statusCode).toBe(404);
    expect((await call("DELETE", `/api/email/unsent/${failed}`)).statusCode).toBe(404);
  });
});
