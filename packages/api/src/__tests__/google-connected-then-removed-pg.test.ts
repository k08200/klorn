import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

// A person connects Google and later removes it, on real Postgres and with the
// real routes. From then on the main account is no sender any more: a new mail
// is refused at once, and one that was still held does not leave.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { prisma } = await import("../db.js");
const describePg = url ? describe : describe.skip;
// It works off every held mail in the database.
lockHeldSends(url, "alone");
const MAIL = { to: "alice@example.com", subject: "Hi", body: "Hello" };

describePg("Google connected, then removed", () => {
  const email = `google-${randomUUID()}@test.local`;
  /** Every request that would leave this machine. */
  const outside = vi.fn(async (_url: unknown) => new Response("{}", { status: 200 }));
  let app: FastifyInstance;
  let userId = "";
  let token = "";

  const connect = async () => {
    const { encryptToken } = await import("../crypto-tokens.js");
    await prisma.userToken.create({
      data: {
        userId,
        provider: "google",
        accessToken: encryptToken("access"),
        refreshToken: encryptToken("refresh"),
        googleEmail: email,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
  };
  const call = (method: "GET" | "POST" | "DELETE", path: string, payload?: object) =>
    app.inject({
      method,
      url: path,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  const main = async () =>
    (await call("GET", "/api/email/inboxes"))
      .json()
      .inboxes.find((inbox: { kind: string }) => inbox.kind === "primary");
  const send = () => call("POST", "/api/email/send", MAIL);
  const held = () => prisma.heldSend.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    vi.stubEnv("MAIL_V3", "true");
    vi.stubGlobal("fetch", outside);
    const { registerDevice, signToken } = await import("../auth.js");
    userId = (await prisma.user.create({ data: { email, sendDelaySeconds: 30 } })).id;
    token = signToken({ userId, email });
    await registerDevice(userId, token, { deviceType: "web" });
    app = Fastify();
    await app.register((await import("../routes/auth.js")).authRoutes, { prefix: "/api/auth" });
    await app.register((await import("../routes/email.js")).emailRoutes, { prefix: "/api/email" });
  });
  afterAll(async () => {
    (await import("../mail/send-queue.js")).stopSendQueue();
    await app.close();
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("while it is connected, a mail is accepted and held", async () => {
    await connect();
    expect(await main()).toMatchObject({ canSend: true, needsReconnect: false });
    const res = await send();
    expect(res.statusCode, res.body).toBe(202);
    expect(await held()).toHaveLength(1);
  });

  it("once it is removed, a new mail is refused at once and nothing more is held", async () => {
    expect((await call("DELETE", "/api/auth/google")).statusCode).toBe(204);
    // Not "reconnect": there is no account left to reconnect.
    expect(await main()).toMatchObject({ canSend: false, needsReconnect: false });
    for (const delay of [30, 0]) {
      await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: delay } });
      const res = await send();
      expect(res.statusCode, res.body).toBe(501);
      expect(res.json()).toMatchObject({ code: "SENDER_NOT_CONNECTED" });
    }
    expect(await held()).toHaveLength(1);
  });

  it("the mail that was still held does not leave, and says that it failed", async () => {
    const { flushDueHeldSends } = await import("../mail/send-queue.js");
    await prisma.heldSend.updateMany({ where: { userId }, data: { sendAt: new Date(0) } });
    await flushDueHeldSends();
    const [mail] = await held();
    expect(mail).toMatchObject({ status: "FAILED" });
    expect(mail?.errorCode).not.toBe("OUTCOME_UNKNOWN");
    expect(await prisma.sentMessage.count({ where: { userId } })).toBe(0);
    // Only the grant was given back; no mail was handed to Google.
    for (const [asked] of outside.mock.calls) expect(String(asked)).toContain("/revoke");
  });

  it("connected again, it is a sender again", async () => {
    await connect();
    await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: 30 } });
    expect(await main()).toMatchObject({ canSend: true });
    expect((await send()).statusCode).toBe(202);
  });
});
