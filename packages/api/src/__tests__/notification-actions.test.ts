/**
 * Toast Done / Later (MAIL_V3, mail.md §12 A6): a short-lived signed token
 * names exactly one (user, notification). The routes:
 *   - are Fastify's default 404 while MAIL_V3 is off (dark, before auth);
 *   - mint a token only for a notification the caller owns (404 otherwise);
 *   - act with the token and no session, only on the token's own notification
 *     and only if it is the token user's own — anything else 404;
 *   - refuse a bad / expired / other-purpose token with 401;
 *   - Done dismisses the mail's attention item and marks the row read; Later
 *     sets the mail's reminder (the web push Later) and marks it read.
 */

import Fastify from "fastify";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const m = vi.hoisted(() => ({
  notificationFindFirst: vi.fn(),
  dismiss: vi.fn(),
  later: vi.fn(),
  markRead: vi.fn(async () => true),
  outcome: vi.fn(),
}));

vi.mock("../db.js", () => {
  const prisma = {
    notification: { findFirst: m.notificationFindFirst },
    user: {
      findUnique: vi.fn(async () => ({ id: "user-1", role: "USER", sessionsInvalidatedAt: null })),
    },
    device: {
      findUnique: vi.fn(async () => ({
        id: "d1",
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../judge/attention-by-email.js", () => ({ dismissEmailAttention: m.dismiss }));
vi.mock("../notify/push-later.js", () => ({ remindLaterFromPush: m.later }));
vi.mock("../background.js", () => ({ markNotificationRead: m.markRead }));
vi.mock("../judge/user-outcome.js", () => ({ noteEmailOutcome: m.outcome }));

const NID = "11111111-1111-1111-1111-111111111111";
const OTHER_NID = "22222222-2222-2222-2222-222222222222";
const SESSION = signToken({ userId: "user-1", email: "t@e.com" });

async function app() {
  const { notificationActionRoutes } = await import("../routes/notification-actions.js");
  const a = Fastify();
  await a.register(notificationActionRoutes, { prefix: "/api/notification-actions" });
  return a;
}

async function call(url: string, payload: unknown, headers: Record<string, string> = {}) {
  const a = await app();
  const res = await a.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json", ...headers },
    payload: JSON.stringify(payload),
  });
  await a.close();
  return res;
}

async function tokenFor(userId: string, notificationId: string) {
  const { mintNotificationActionToken } = await import("../routes/notification-actions.js");
  return mintNotificationActionToken(userId, notificationId).token;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MAIL_V3 = "true";
  m.notificationFindFirst.mockResolvedValue({ id: NID, sourceEmailId: "email-1" });
  m.dismiss.mockResolvedValue({ ok: true, itemId: "item-1", alreadyClear: false });
  m.later.mockResolvedValue({ ok: true, created: true });
});

afterEach(() => {
  delete process.env.MAIL_V3;
  delete process.env.ROLLOUT_COHORT_USER_IDS;
});

describe("dark while MAIL_V3 is off", () => {
  it("every route is Fastify's default 404, even with a valid token", async () => {
    const token = await tokenFor("user-1", NID);
    delete process.env.MAIL_V3;
    const res = await call(`/api/notification-actions/${NID}/done`, { token });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "Not Found", statusCode: 404 });
    expect(m.notificationFindFirst).not.toHaveBeenCalled();
  });

  it("cohort mode: a user outside the cohort gets the same 404", async () => {
    process.env.MAIL_V3 = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    const res = await call(`/api/notification-actions/${NID}/done`, {
      token: await tokenFor("user-1", NID),
    });
    expect(res.statusCode).toBe(404);
    expect(m.dismiss).not.toHaveBeenCalled();
  });
});

describe("POST /token", () => {
  it("needs a session", async () => {
    const res = await call("/api/notification-actions/token", { notificationId: NID });
    expect(res.statusCode).toBe(401);
  });

  it("mints for the caller's own notification only", async () => {
    const res = await call(
      "/api/notification-actions/token",
      { notificationId: NID },
      { authorization: `Bearer ${SESSION}` },
    );
    expect(res.statusCode).toBe(200);
    expect(m.notificationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: NID, userId: "user-1" } }),
    );
    const body = res.json();
    expect(body.notificationId).toBe(NID);
    const { verifyNotificationActionToken } = await import("../routes/notification-actions.js");
    expect(verifyNotificationActionToken(body.token)).toEqual({
      userId: "user-1",
      notificationId: NID,
    });
    const ttl = new Date(body.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(5 * 3600_000);
    expect(ttl).toBeLessThanOrEqual(6 * 3600_000);

    m.notificationFindFirst.mockResolvedValueOnce(null);
    const foreign = await call(
      "/api/notification-actions/token",
      { notificationId: OTHER_NID },
      { authorization: `Bearer ${SESSION}` },
    );
    expect(foreign.statusCode).toBe(404);
  });
});

describe("Done / Later with the token", () => {
  it("Done dismisses the mail's attention item and marks the notification read", async () => {
    const res = await call(`/api/notification-actions/${NID}/done`, {
      token: await tokenFor("user-1", NID),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, action: "done", alreadyClear: false });
    expect(m.notificationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: NID, userId: "user-1" } }),
    );
    expect(m.dismiss).toHaveBeenCalledWith("user-1", "email-1");
    expect(m.outcome).toHaveBeenCalledWith("user-1", "email-1", "DISMISSED");
    expect(m.markRead).toHaveBeenCalledWith("user-1", NID);
  });

  it("Later sets the mail's reminder and marks the notification read", async () => {
    const res = await call(`/api/notification-actions/${NID}/later`, {
      token: await tokenFor("user-1", NID),
    });
    expect(res.statusCode).toBe(200);
    expect(m.later).toHaveBeenCalledWith({ userId: "user-1", emailId: "email-1" });
    expect(m.outcome).toHaveBeenCalledWith("user-1", "email-1", "SNOOZED");
    expect(m.markRead).toHaveBeenCalledWith("user-1", NID);
  });

  it("Later on a notification with no mail is 422; Done just marks it read", async () => {
    m.notificationFindFirst.mockResolvedValue({ id: NID, sourceEmailId: null });
    const token = await tokenFor("user-1", NID);
    expect((await call(`/api/notification-actions/${NID}/later`, { token })).statusCode).toBe(422);
    const done = await call(`/api/notification-actions/${NID}/done`, { token });
    expect(done.statusCode).toBe(200);
    expect(m.dismiss).not.toHaveBeenCalled();
    expect(m.markRead).toHaveBeenCalledWith("user-1", NID);
  });

  it("a token for another notification acts on nothing: 404", async () => {
    const res = await call(`/api/notification-actions/${OTHER_NID}/done`, {
      token: await tokenFor("user-1", NID),
    });
    expect(res.statusCode).toBe(404);
    expect(m.notificationFindFirst).not.toHaveBeenCalled();
    expect(m.dismiss).not.toHaveBeenCalled();
  });

  it("a notification that is not the token user's own is 404 (ownership guard)", async () => {
    m.notificationFindFirst.mockResolvedValue(null);
    const res = await call(`/api/notification-actions/${NID}/done`, {
      token: await tokenFor("user-1", NID),
    });
    expect(res.statusCode).toBe(404);
    expect(m.dismiss).not.toHaveBeenCalled();
    expect(m.markRead).not.toHaveBeenCalled();
  });

  it("a forged, expired or other-purpose token is 401", async () => {
    const { resolveEffectiveJwtSecret } = await import("../auth.js");
    const forged = jwt.sign(
      { kind: "notification-action", userId: "user-1", notificationId: NID },
      "nope",
    );
    const sessionAsToken = SESSION;
    const otherPurpose = jwt.sign(
      { kind: "push-later", userId: "user-1", notificationId: NID },
      resolveEffectiveJwtSecret(),
    );
    for (const token of [forged, sessionAsToken, otherPurpose, "x"]) {
      const res = await call(`/api/notification-actions/${NID}/done`, { token });
      expect(res.statusCode).toBe(401);
    }
    vi.useFakeTimers();
    try {
      const token = await tokenFor("user-1", NID);
      vi.setSystemTime(Date.now() + 6 * 3600_000 + 1000);
      const { verifyNotificationActionToken } = await import("../routes/notification-actions.js");
      expect(verifyNotificationActionToken(token)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(m.dismiss).not.toHaveBeenCalled();
  });
});
