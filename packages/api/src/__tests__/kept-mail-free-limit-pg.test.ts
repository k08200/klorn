import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

// A Free user's mail that could not be sent, with both switches on
// (FAILED_SEND_KEPT_ENABLED, FREE_OWN_SEND_ENABLED): the text is kept, and its
// place in the daily limit comes back only when the mail certainly did not leave.
// The real routes, queue and tables; only the mail provider is a stub.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  return value;
});
const provider = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../notify/push.js", async (original) => ({
  ...(await original<object>()),
  sendPushNotification: vi.fn(async () => undefined),
}));
vi.mock("../mail/providers/dispatch.js", async (original) => ({
  ...(await original<object>()),
  mailActionsFor: async () => ({
    provider: "GOOGLE",
    sendEmail: provider.sendEmail,
    getReplyHeaders: async () => ({ messageId: null, references: null }),
  }),
}));

const { prisma } = await import("../db.js");
const { FREE_OWN_SEND_RECIPIENTS } = await import("../mail/free-send-count.js");
const { SendOutcomeUnknownError } = await import("../mail/providers/send-outcome-unknown.js");
const { flushHeldSend, settleStaleSending, stopSendQueue } = await import("../mail/send-queue.js");
const describePg = url ? describe : describe.skip;
// It works off every held mail in the database.
lockHeldSends(url, "alone");
const MAIL = { to: "to@partner.example", subject: "Hello", body: "what I wrote" };

describePg("a Free user's mail that could not be sent", () => {
  let app: FastifyInstance;
  let userId = "";
  let token = "";
  const users: string[] = [];

  const call = (method: "GET" | "POST" | "DELETE", path: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/email${path}`,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  const send = () => call("POST", "/send", MAIL);
  const held = async (): Promise<string> => {
    const res = await send();
    expect(res.statusCode, res.body).toBe(202);
    return res.json().outboxId;
  };
  const leave = (id: string) => flushHeldSend(id, { force: true });
  const kept = async () => (await call("GET", "/unsent")).json().mails;

  beforeAll(async () => {
    app = Fastify();
    await app.register((await import("../routes/email.js")).emailRoutes, { prefix: "/api/email" });
  });
  beforeEach(async () => {
    for (const name of ["MAIL_V3", "FREE_OWN_SEND_ENABLED", "FAILED_SEND_KEPT_ENABLED"]) {
      vi.stubEnv(name, "true");
    }
    provider.sendEmail.mockReset();
    provider.sendEmail.mockResolvedValue({ success: true, messageId: `sent-${randomUUID()}` });
    const { registerDevice, signToken } = await import("../auth.js");
    const email = `kept-free-${randomUUID()}@test.local`;
    userId = (await prisma.user.create({ data: { email, plan: "FREE", sendDelaySeconds: 30 } })).id;
    users.push(userId);
    token = signToken({ userId, email });
    await registerDevice(userId, token, { deviceType: "web" });
    await prisma.userToken.create({
      data: { userId, provider: "google", accessToken: "x", refreshToken: "x" },
    });
    // One place is left today.
    await prisma.freeSendSlot.create({
      data: { userId, recipients: FREE_OWN_SEND_RECIPIENTS - 1 },
    });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    stopSendQueue();
    await app.close();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("refused: kept, its place comes back, and sent again it counts once", async () => {
    provider.sendEmail.mockResolvedValueOnce({ error: "Refused" });
    const first = await held();
    expect((await send()).statusCode).toBe(429);
    expect(await leave(first)).toBe("failed");
    expect(await kept()).toMatchObject([{ id: first, state: "not_sent", body: MAIL.body }]);

    const again = await held();
    expect((await call("DELETE", `/unsent/${first}`)).statusCode).toBe(204);
    expect(await leave(again)).toBe("sent");
    expect(await kept()).toEqual([]);
    expect(provider.sendEmail).toHaveBeenCalledTimes(2);
    expect((await send()).statusCode).toBe(429);
  });

  it("sent again on a full day: 429, no new row, the kept copy unchanged", async () => {
    provider.sendEmail.mockResolvedValueOnce({ error: "Refused" });
    const id = await held();
    await leave(id);
    // Another mail takes the place that came back.
    expect(await leave(await held())).toBe("sent");
    const rows = () => prisma.heldSend.findMany({ where: { userId }, orderBy: { id: "asc" } });
    const [before, listed] = [await rows(), await kept()];
    const slots = await prisma.freeSendSlot.count({ where: { userId } });
    const res = await send();
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe("FREE_SEND_LIMIT");
    expect(await rows()).toEqual(before);
    expect(await kept()).toEqual(listed);
    expect(listed).toMatchObject([{ id, state: "not_sent", body: MAIL.body }]);
    expect(await prisma.freeSendSlot.count({ where: { userId } })).toBe(slots);
    expect(provider.sendEmail).toHaveBeenCalledTimes(2);
  });

  it("discarding a refused one neither takes nor gives a second place", async () => {
    provider.sendEmail.mockResolvedValueOnce({ error: "Refused" });
    const id = await held();
    await leave(id);
    expect((await call("DELETE", `/unsent/${id}`)).statusCode).toBe(204);
    await held();
    expect((await send()).statusCode).toBe(429);
  });

  it.each([
    ["no answer", new SendOutcomeUnknownError("unknown")],
    ["an error on the way", new Error("socket hang up")],
  ])("%s: kept as unconfirmed, and its place stays taken", async (_name, error) => {
    provider.sendEmail.mockRejectedValueOnce(error);
    const id = await held();
    expect(await leave(id)).toBe("failed");
    expect(await kept()).toMatchObject([{ id, state: "unconfirmed", body: MAIL.body }]);
    expect((await send()).statusCode).toBe(429);
    // Discarding the text does not undo what may have left.
    expect((await call("DELETE", `/unsent/${id}`)).statusCode).toBe(204);
    expect((await send()).statusCode).toBe(429);
  });

  it("cut off by a restart: kept as unconfirmed, and its place stays taken", async () => {
    const id = await held();
    await prisma.$executeRaw`
      UPDATE "HeldSend" SET status = 'SENDING', "updatedAt" = now() - interval '1 hour'
      WHERE id = ${id}`;
    await settleStaleSending(new Date());
    expect(await kept()).toMatchObject([{ id, state: "unconfirmed" }]);
    expect((await send()).statusCode).toBe(429);
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });
});
