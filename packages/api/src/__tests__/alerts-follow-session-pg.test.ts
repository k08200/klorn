import { createHash, randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Alerts follow the session (auth/end-sessions.ts), through the real routes on a
// real Postgres: the "no session left" rule is a relation filter inside a
// DELETE, and the password paths must roll back whole. Skipped unless
// KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

const google = vi.hoisted(() => ({ email: "" }));
vi.mock("../mail/gmail.js", async (original) => ({
  ...(await original<typeof import("../mail/gmail.js")>()),
  getOAuth2Client: () => ({ getToken: async () => ({ tokens: { access_token: "at" } }) }),
  getGoogleUserInfo: async () => ({ email: google.email, verified_email: true, name: "Owner" }),
}));
vi.mock("../notify/welcome-email.js", () => ({ maybeSendWelcomeEmail: async () => {} }));

import { trackSocket } from "../auth/open-sockets.js";
import { completeSocialLogin } from "../auth/social-login.js";
import { hashPassword, hashToken, registerDevice, signToken } from "../auth.js";
import { prisma } from "../db.js";
import { authRoutes } from "../routes/auth.js";
import { deviceRoutes } from "../routes/devices.js";
import { notificationRoutes } from "../routes/notifications.js";

const describePg = url ? describe : describe.skip;
const PASSWORD = "old-password-1";
const created: string[] = [];
let app: FastifyInstance;
let me: { id: string; email: string };
let bystander: { id: string; email: string };

async function person(verified = true) {
  const email = `alerts-${randomUUID()}@test.example`;
  const user = await prisma.user.create({
    data: { email, emailVerified: verified, passwordHash: await hashPassword(PASSWORD) },
  });
  created.push(user.id);
  return { id: user.id, email };
}

async function session(user: { id: string; email: string }) {
  // The random part keeps two tokens of the same second apart.
  const token = signToken({ userId: user.id, email: user.email, n: randomUUID() } as never);
  const deviceId = await registerDevice(user.id, token, {});
  return { token, deviceId, headers: { authorization: `Bearer ${token}` } };
}

async function alerts(userId: string, browser: string) {
  await prisma.devicePushToken.create({
    data: { userId, token: randomUUID(), platform: "android" },
  });
  await prisma.pushSubscription.create({
    data: {
      userId,
      endpoint: `https://push.example/${randomUUID()}`,
      p256dh: "k",
      auth: "a",
      deviceId: browser,
    },
  });
}

/** The alerts one signed-in client registers for itself, through the routes. */
async function registerAlerts(headers: { authorization: string }, client: string) {
  const phone = await app.inject({
    method: "POST",
    url: "/api/notifications/push/device-token/register",
    headers,
    payload: { token: `phone-${client}`, platform: "android" },
  });
  const browser = await app.inject({
    method: "POST",
    url: "/api/notifications/push/subscribe",
    headers,
    payload: {
      endpoint: `https://fcm.googleapis.com/fcm/send/${client}`,
      keys: { p256dh: "k", auth: "a" },
      origin: "http://localhost:8001",
      deviceId: `browser-${client}`,
    },
  });
  expect([phone.statusCode, browser.statusCode]).toEqual([201, 201]);
}

/** Whose alerts are left, by the client that registered them. */
async function ringing(userId: string) {
  const [phones, browsers] = await Promise.all([
    prisma.devicePushToken.findMany({ where: { userId }, select: { token: true } }),
    prisma.pushSubscription.findMany({ where: { userId }, select: { deviceId: true } }),
  ]);
  return [...phones.map((p) => p.token), ...browsers.map((b) => b.deviceId)].sort();
}

async function left(userId: string) {
  const where = { userId };
  const [sessions, phones, browsers] = await Promise.all([
    prisma.device.count({ where }),
    prisma.devicePushToken.count({ where }),
    prisma.pushSubscription.count({ where }),
  ]);
  return { sessions, phones, browsers };
}
const NOTHING = { sessions: 0, phones: 0, browsers: 0 };

describePg("alerts follow the session on Postgres", () => {
  beforeAll(async () => {
    app = Fastify();
    await app.register(authRoutes, { prefix: "/api/auth" });
    await app.register(deviceRoutes, { prefix: "/api/devices" });
    await app.register(notificationRoutes, { prefix: "/api/notifications" });
  });
  afterAll(async () => {
    await app.close();
    await prisma.user.deleteMany({ where: { id: { in: created } } });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    me = await person();
    bystander = await person();
    await session(bystander);
    await alerts(bystander.id, "browser-b");
  });
  const bystanderKeepsAll = async () =>
    expect(await left(bystander.id)).toEqual({ sessions: 1, phones: 1, browsers: 1 });

  it("a password change removes every session, phone and browser, and closes open sockets", async () => {
    const here = await session(me);
    await session(me);
    await alerts(me.id, "browser-a");
    const mine = vi.fn();
    const theirs = vi.fn();
    trackSocket({ userId: me.id, tokenHash: hashToken(here.token), close: mine });
    const untrack = trackSocket({ userId: bystander.id, tokenHash: "x", close: theirs });

    const change = (currentPassword: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/change-password",
        headers: here.headers,
        payload: { currentPassword, newPassword: "new-password-1" },
      });
    expect((await change("wrong-password")).statusCode).toBe(401);
    expect(await left(me.id)).toEqual({ sessions: 2, phones: 1, browsers: 1 });

    expect((await change(PASSWORD)).statusCode).toBe(200);
    expect(await left(me.id)).toEqual(NOTHING);
    expect(mine).toHaveBeenCalledWith(4001, expect.any(String));
    expect(theirs).not.toHaveBeenCalled();
    untrack();
    await bystanderKeepsAll();
  });

  it("a password reset does the same", async () => {
    await session(me);
    await alerts(me.id, "browser-a");
    await prisma.user.update({
      where: { id: me.id },
      data: {
        resetToken: createHash("sha256").update(`reset-${me.id}`).digest("hex"),
        resetTokenExp: new Date(Date.now() + 60_000),
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      payload: { token: `reset-${me.id}`, newPassword: "new-password-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(await left(me.id)).toEqual(NOTHING);
    await bystanderKeepsAll();
  });

  it("a Google sign-in that voids an unverified password removes what came before it", async () => {
    const early = await person(false);
    await session(early);
    await alerts(early.id, "browser-a");
    google.email = early.email;
    const state = signToken(
      { userId: "__login__", email: "__google_login__", lb: "A".repeat(43) } as never,
      "10m",
    );
    const res = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=abc&state=${encodeURIComponent(state)}`,
    });
    expect(res.statusCode).toBe(302);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: early.id } });
    expect(user).toMatchObject({ passwordHash: null, emailVerified: true });
    expect(await left(early.id)).toMatchObject({ phones: 0, browsers: 0 });
  });

  it("so does an Apple or Naver sign-in, and a verified account keeps its alerts", async () => {
    const early = await person(false);
    for (const user of [early, me]) {
      await session(user);
      await alerts(user.id, "browser-a");
      await completeSocialLogin(
        {
          provider: "NAVER",
          subject: randomUUID(),
          email: user.email,
          emailVerified: true,
          name: null,
        } as never,
        { ip: "127.0.0.1", userAgent: "" },
      );
    }
    expect(await left(early.id)).toMatchObject({ phones: 0, browsers: 0 });
    expect(await left(me.id)).toEqual({ sessions: 2, phones: 1, browsers: 1 });
  });

  it("signing out one browser removes that browser only", async () => {
    const here = await session(me);
    await session(me);
    await alerts(me.id, "browser-a");
    await alerts(me.id, "browser-c");
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: here.headers,
      payload: { pushDeviceId: "browser-a" },
    });
    expect(res.statusCode).toBe(200);
    expect(await left(me.id)).toEqual({ sessions: 1, phones: 2, browsers: 1 });
    await bystanderKeepsAll();

    // The same token again, naming another browser: the session is over.
    await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: here.headers,
      payload: { pushDeviceId: "browser-c" },
    });
    expect(await left(me.id)).toEqual({ sessions: 1, phones: 2, browsers: 1 });
  });

  it("the last session to end takes the rest, from an older client that names nothing", async () => {
    const here = await session(me);
    await alerts(me.id, "browser-a");
    await app.inject({ method: "POST", url: "/api/auth/logout", headers: here.headers });
    expect(await left(me.id)).toEqual(NOTHING);
    await bystanderKeepsAll();
  });

  it("removing one device in Settings ends the alerts it registered, and no others", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const here = await session(me);
    const other = await session(me);
    await registerAlerts(here.headers, a);
    await registerAlerts(other.headers, b);
    await app.inject({
      method: "DELETE",
      url: `/api/devices/${other.deviceId}`,
      headers: here.headers,
    });
    expect(await ringing(me.id)).toEqual([`browser-${a}`, `phone-${a}`]);
    await bystanderKeepsAll();
  });

  it("alerts registered again belong to the newer session", async () => {
    const a = randomUUID();
    const before = await session(me);
    await registerAlerts(before.headers, a);
    const now = await session(me);
    await registerAlerts(now.headers, a);
    await app.inject({
      method: "DELETE",
      url: `/api/devices/${before.deviceId}`,
      headers: now.headers,
    });
    expect(await ringing(me.id)).toEqual([`browser-${a}`, `phone-${a}`]);
  });

  it("a session the device limit ends takes its alerts along", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await registerAlerts((await session(me)).headers, a);
    await registerAlerts((await session(me)).headers, b);
    await session(me);
    expect(await ringing(me.id)).toHaveLength(4);
    await session(me);
    expect(await ringing(me.id)).toEqual([`browser-${b}`, `phone-${b}`]);
  });

  it("a row from before the session column keeps ringing while a session is left", async () => {
    const here = await session(me);
    const other = await session(me);
    await alerts(me.id, "browser-a");
    const close = vi.fn();
    trackSocket({ userId: me.id, tokenHash: hashToken(other.token), close });
    const res = await app.inject({
      method: "DELETE",
      url: `/api/devices/${other.deviceId}`,
      headers: here.headers,
    });
    expect(res.statusCode).toBe(200);
    expect(await left(me.id)).toEqual({ sessions: 1, phones: 1, browsers: 1 });
    expect(close).toHaveBeenCalledOnce();
  });
});
