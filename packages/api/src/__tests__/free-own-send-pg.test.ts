import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A Free user sends the mail they wrote (FREE_OWN_SEND_ENABLED): the real guard,
// routes, limit, queue and tables; only the mail provider is a stub.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  return value;
});
const provider = vi.hoisted(() => ({ sendEmail: vi.fn() }));
const reports = vi.hoisted(() => ({ captureError: vi.fn() }));

vi.mock("../sentry.js", () => reports);
vi.mock("../auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth.js")>()),
  requireAuth: async (request: { headers: Record<string, string>; userId?: string }) => {
    request.userId = request.headers["x-test-user"];
  },
  getUserId: (request: { headers: Record<string, string> }) => request.headers["x-test-user"],
}));
vi.mock("../mail/providers/dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/providers/dispatch.js")>()),
  mailActionsFor: async () => ({
    provider: "GOOGLE",
    sendEmail: provider.sendEmail,
    getReplyHeaders: async () => ({ messageId: null, references: null }),
  }),
}));

import { prisma } from "../db.js";
import { FREE_OWN_SEND_RECIPIENTS } from "../mail/free-send-count.js";
import { SendOutcomeUnknownError } from "../mail/providers/send-outcome-unknown.js";
import { cancelHeldSend, flushHeldSend, stopSendQueue } from "../mail/send-queue.js";
import { purgeUserData } from "../purge-user-data.js";
import { authRoutes } from "../routes/auth.js";
import { billingRoutes } from "../routes/billing.js";
import { emailForwardRoutes } from "../routes/email-forward.js";
import { registerEmailMutationsRoutes } from "../routes/email-mutations.js";
import { registerEmailRepliesRoutes } from "../routes/email-replies.js";
import { deleteUserAndAllData } from "../user-deletion.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");
const DAY = 24 * 3_600_000;
const SECRET = "the-words-of-the-mail";
const created: string[] = [];
let app: FastifyInstance;
let userId = "";
let mailId = "";

/** Without it nothing can leave from the primary account. */
const connectGoogle = (user: string) =>
  prisma.userToken.create({
    data: { userId: user, provider: "google", accessToken: "x", refreshToken: "x" },
  });

async function seedUser(data: { plan?: "FREE" | "PRO"; sendDelaySeconds?: number } = {}) {
  const user = await prisma.user.create({
    data: { email: `free-${randomUUID()}@test.local`, sendDelaySeconds: 0, ...data },
  });
  created.push(user.id);
  await connectGoogle(user.id);
  const mail = await prisma.emailMessage.create({
    data: {
      userId: user.id,
      gmailId: `g-${randomUUID()}`,
      from: "Mina <mina@partner.example>",
      to: "me@test.local",
      subject: "Lunch",
      body: "Lunch on Friday?",
      receivedAt: new Date(),
    },
  });
  userId = user.id;
  mailId = mail.id;
}

const people = (count: number) =>
  Array.from({ length: count }, (_, i) => `person${i}@partner.example`);

function post(path: string, payload: object, user = userId) {
  return app.inject({
    method: "POST",
    url: `/api/email${path}`,
    headers: { "x-test-user": user },
    payload,
  });
}

const send = (more: object = {}, user = userId) =>
  post("/send", { to: "to@partner.example", subject: "Hello", body: SECRET, ...more }, user);

function compose(fields: Record<string, string> = {}) {
  const boundary = "----free";
  const all = { to: "to@partner.example", subject: "Hello", body: SECRET, ...fields };
  const payload = `${Object.entries(all)
    .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join("")}--${boundary}--\r\n`;
  return app.inject({
    method: "POST",
    url: "/api/email/compose",
    headers: {
      "x-test-user": userId,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload,
  });
}

/** `recipients` people already written to, `hoursAgo`. */
const used = (recipients: number, hoursAgo = 1) =>
  prisma.freeSendSlot.create({
    data: { userId, recipients, createdAt: new Date(Date.now() - hoursAgo * 3_600_000) },
  });
const slots = () => prisma.freeSendSlot.findMany({ where: { userId } });

const WAYS: Array<[string, () => ReturnType<typeof send>]> = [
  ["send", () => send()],
  ["compose", () => compose()],
  ["reply", () => post(`/${mailId}/reply`, { body: SECRET })],
  ["forward", () => post(`/${mailId}/forward`, { to: "to@partner.example", note: SECRET })],
];

beforeAll(async () => {
  if (!url) return;
  app = Fastify();
  await app.register(
    async (scope) => {
      await registerEmailMutationsRoutes(scope);
      await registerEmailRepliesRoutes(scope);
      await scope.register(emailForwardRoutes({ gate: () => true }));
    },
    { prefix: "/api/email" },
  );
  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(billingRoutes, { prefix: "/api/billing" });
  await app.ready();
});

beforeEach(async () => {
  if (!url) return;
  vi.stubEnv("FREE_OWN_SEND_ENABLED", "true");
  vi.stubEnv("COMPOSE_V2_ENABLED", "true");
  vi.stubEnv("MAIL_V3", "true");
  provider.sendEmail.mockReset();
  provider.sendEmail.mockImplementation(async () => ({
    success: true,
    messageId: `sent-${randomUUID()}`,
  }));
  reports.captureError.mockReset();
  await seedUser();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (!url) return;
  stopSendQueue();
  await app.close();
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describePg("a Free user's own mail", () => {
  it.each(WAYS)("%s: refused as before while the switch is off", async (_way, run) => {
    vi.stubEnv("FREE_OWN_SEND_ENABLED", "");
    const res = await run();
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("ENTITLEMENT_REQUIRED");
    expect(provider.sendEmail).not.toHaveBeenCalled();
    expect(await slots()).toHaveLength(0);
  });

  it.each(WAYS)("%s: leaves with the switch on, and counts", async (_way, run) => {
    const res = await run();
    expect(res.statusCode, res.body).toBe(200);
    expect(provider.sendEmail).toHaveBeenCalledTimes(1);
    expect(await slots()).toMatchObject([{ recipients: 1, heldSendId: null }]);
  });

  it.each(WAYS)("%s: over the limit is a 429 and nothing leaves", async (_way, run) => {
    const first = await used(FREE_OWN_SEND_RECIPIENTS);
    const res = await run();
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({
      code: "FREE_SEND_LIMIT",
      limit: 50,
      opensAt: new Date(first.createdAt.getTime() + DAY).toISOString(),
    });
    expect(provider.sendEmail).not.toHaveBeenCalled();
    expect(await prisma.sendReceipt.count({ where: { userId } })).toBe(0);
    expect(await slots()).toHaveLength(1);
  });

  it.each(WAYS)("%s: held, over the limit, is a 429 and nothing is held", async (_way, run) => {
    await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: 30 } });
    await used(FREE_OWN_SEND_RECIPIENTS);
    expect((await run()).statusCode).toBe(429);
    expect(await prisma.heldSend.count({ where: { userId } })).toBe(0);
  });

  it.each(WAYS)("%s: held counts at once, and not after Undo", async (_way, run) => {
    await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: 30 } });
    await used(FREE_OWN_SEND_RECIPIENTS - 1);
    const held = await run();
    expect(held.statusCode, held.body).toBe(202);
    expect((await run()).statusCode).toBe(429);
    expect(await cancelHeldSend(userId, held.json().outboxId)).toEqual({ kind: "cancelled" });
    expect((await run()).statusCode).toBe(202);
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });

  it("counts To, Cc and Bcc", async () => {
    await used(FREE_OWN_SEND_RECIPIENTS - 5);
    const [a, b, c, d, e] = people(5);
    expect((await send({ cc: [a, b], bcc: [c, d, e] })).statusCode).toBe(429);
    expect((await send({ cc: [a, b], bcc: [c, d] })).statusCode).toBe(200);
    expect((await compose({ cc: JSON.stringify([a]) })).statusCode).toBe(429);
    expect(
      (await post(`/${mailId}/forward`, { to: "to@partner.example", bcc: [a] })).statusCode,
    ).toBe(429);
  });

  it("two at the same moment never both take the last room", async () => {
    await used(FREE_OWN_SEND_RECIPIENTS - 20);
    const cc = people(14);
    const answers = await Promise.all(Array.from({ length: 6 }, () => send({ cc })));
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 429, 429, 429, 429, 429]);
    expect(provider.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("one user's mail never counts for another", async () => {
    await used(FREE_OWN_SEND_RECIPIENTS);
    const full = userId;
    await seedUser();
    expect((await send()).statusCode).toBe(200);
    expect((await send({}, full)).statusCode).toBe(429);
  });

  it("a mail from more than 24 hours ago no longer counts", async () => {
    await used(FREE_OWN_SEND_RECIPIENTS, 24.01);
    expect((await send()).statusCode).toBe(200);
  });

  it("a refused mail does not count, one that may have gone does", async () => {
    await used(FREE_OWN_SEND_RECIPIENTS - 1);
    provider.sendEmail.mockResolvedValueOnce({ error: "Refused" });
    expect((await send()).statusCode).toBe(400);
    provider.sendEmail.mockRejectedValueOnce(new SendOutcomeUnknownError("unknown"));
    expect((await send()).statusCode).toBe(502);
    expect((await send()).statusCode).toBe(429);
  });

  it("a held mail that is refused when it leaves stops counting", async () => {
    await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: 30 } });
    await used(FREE_OWN_SEND_RECIPIENTS - 1);
    provider.sendEmail.mockResolvedValueOnce({ error: "Refused" });
    const first = await send();
    expect(await flushHeldSend(first.json().outboxId, { force: true })).toBe("failed");
    const second = await send();
    expect(second.statusCode).toBe(202);
    expect(await flushHeldSend(second.json().outboxId, { force: true })).toBe("sent");
    expect((await send()).statusCode).toBe(429);
  });

  it.each([0, 30])("a forward tried again is one mail (undo time %i s)", async (delay) => {
    await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: delay } });
    await used(FREE_OWN_SEND_RECIPIENTS - 1);
    const body = { to: "to@partner.example", note: SECRET, requestId: "request-0001" };
    const tries = await Promise.all([
      post(`/${mailId}/forward`, body),
      post(`/${mailId}/forward`, body),
    ]);
    for (const answer of tries) expect([200, 202, 502]).toContain(answer.statusCode);
    expect((await post(`/${mailId}/forward`, body)).statusCode).toBe(delay ? 202 : 200);
    expect(provider.sendEmail).toHaveBeenCalledTimes(delay ? 0 : 1);
    expect(await prisma.heldSend.count({ where: { userId } })).toBe(1);
    expect((await send()).statusCode).toBe(429);
  });

  it.each([
    ["the last room", FREE_OWN_SEND_RECIPIENTS - 1],
    ["room to spare", 0],
  ])("a second try while the first is leaving never says it was not sent (%s)", async (_n, was) => {
    if (was) await used(was);
    let leave = () => {};
    const leaving = new Promise<void>((resolve) => {
      leave = resolve;
    });
    let started = () => {};
    const atProvider = new Promise<void>((resolve) => {
      started = resolve;
    });
    provider.sendEmail.mockImplementationOnce(async () => {
      started();
      await leaving;
      return { success: true, messageId: "sent-once" };
    });
    // The second try passed its first look before the first one was written down.
    const look = prisma.heldSend.findFirst.bind(prisma.heldSend);
    const body = { to: "to@partner.example", note: SECRET, requestId: "request-0002" };
    const first = post(`/${mailId}/forward`, body);
    await atProvider;
    const looks = vi
      .spyOn(prisma.heldSend, "findFirst")
      .mockImplementationOnce((async () => null) as never)
      .mockImplementationOnce((async () => null) as never)
      .mockImplementation(look as never);
    const second = await post(`/${mailId}/forward`, body);
    expect(looks).toHaveBeenCalledTimes(3);
    expect(second.statusCode).toBe(502);
    expect(second.json().code).toBe("SEND_OUTCOME_UNKNOWN");
    leave();
    expect((await first).statusCode).toBe(200);
    expect(provider.sendEmail).toHaveBeenCalledTimes(1);
    expect(await slots()).toHaveLength(was ? 2 : 1);
  });

  it("a second try whose count cannot be read is answered by the first one", async () => {
    const body = { to: "to@partner.example", note: SECRET, requestId: "request-0003" };
    const look = prisma.heldSend.findFirst.bind(prisma.heldSend);
    expect((await post(`/${mailId}/forward`, body)).statusCode).toBe(200);
    vi.spyOn(prisma.heldSend, "findFirst")
      .mockImplementationOnce((async () => null) as never)
      .mockImplementationOnce((async () => null) as never)
      .mockImplementation(look as never);
    vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error("database away"));
    expect((await post(`/${mailId}/forward`, body)).statusCode).toBe(200);
    expect(provider.sendEmail).toHaveBeenCalledTimes(1);
  });

  it.each([
    { flag: "", plan: "FREE", may: false, onFree: false },
    { flag: "on", plan: "FREE", may: true, onFree: true },
    { flag: "cohort", plan: "FREE", may: false, onFree: false },
    { flag: "", plan: "PRO", may: true, onFree: false },
    { flag: "on", plan: "PRO", may: true, onFree: true },
  ] as const)("the account says what the send does: %o", async ({ flag, plan, may, onFree }) => {
    vi.stubEnv("FREE_OWN_SEND_ENABLED", flag);
    await seedUser({ plan });
    const get = async (path: string) => {
      const res = await app.inject({ url: path, headers: { "x-test-user": userId } });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const me = await get("/api/auth/me");
    expect(me.user).toMatchObject({ entitled: plan === "PRO", canSendOwnMail: may });
    expect(await get("/api/billing/status")).toMatchObject({ plan, freeOwnSend: onFree });
    expect((await send()).statusCode).toBe(may ? 200 : 403);
  });

  it("a held mail leaves although the plan or the switch changed meanwhile", async () => {
    const setPlan = (plan: "FREE" | "PRO") =>
      prisma.user.update({ where: { id: userId }, data: { plan, sendDelaySeconds: 30 } });
    const leaves = async (id: string) =>
      expect(await flushHeldSend(id, { force: true })).toBe("sent");

    await setPlan("PRO");
    const fromPro = await send();
    await setPlan("FREE");
    await leaves(fromPro.json().outboxId);
    // Sent on Pro: nothing of it counts on Free.
    expect(await slots()).toHaveLength(0);

    const fromFree = await send();
    await setPlan("PRO");
    await leaves(fromFree.json().outboxId);

    await setPlan("FREE");
    const beforeOff = await send();
    vi.stubEnv("FREE_OWN_SEND_ENABLED", "");
    await leaves(beforeOff.json().outboxId);
    expect((await send()).statusCode).toBe(403);
    expect(provider.sendEmail).toHaveBeenCalledTimes(3);
  });

  it("wiping the data keeps the last day's count, deleting the account removes it", async () => {
    await used(FREE_OWN_SEND_RECIPIENTS);
    await used(3, 30);
    await prisma.$transaction((tx) => purgeUserData(tx as never, userId), { timeout: 30_000 });
    expect(await slots()).toMatchObject([{ recipients: FREE_OWN_SEND_RECIPIENTS }]);
    await connectGoogle(userId);
    expect((await send()).statusCode).toBe(429);
    await deleteUserAndAllData(userId);
    expect(await slots()).toHaveLength(0);
  });

  it("refuses when the count cannot be read, and says nothing of the mail", async () => {
    vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error("database away"));
    const log = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")];
    const res = await send();
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("FREE_SEND_UNAVAILABLE");
    expect(provider.sendEmail).not.toHaveBeenCalled();
    const said = JSON.stringify([
      res.body,
      reports.captureError.mock.calls,
      ...log.map((l) => l.mock.calls),
    ]);
    expect(reports.captureError).toHaveBeenCalled();
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain("to@partner.example");
  });

  it("gives the room back when the mail could not be held", async () => {
    await prisma.user.update({ where: { id: userId }, data: { sendDelaySeconds: 30 } });
    vi.spyOn(prisma.heldSend, "create").mockRejectedValueOnce(new Error("database away"));
    expect((await send()).statusCode).toBe(500);
    expect(await slots()).toHaveLength(0);
  });

  it("Pro has no such limit and leaves no slot", async () => {
    await seedUser({ plan: "PRO" });
    await used(FREE_OWN_SEND_RECIPIENTS);
    expect((await send({ cc: people(19) })).statusCode).toBe(200);
    expect(await slots()).toHaveLength(1);
  });

  it("a cohort switch opens it to the cohort only", async () => {
    vi.stubEnv("FREE_OWN_SEND_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", userId);
    expect((await send()).statusCode).toBe(200);
    await seedUser();
    expect((await send()).statusCode).toBe(403);
  });
});
