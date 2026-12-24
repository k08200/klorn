/** PATCH /api/inbox/customer-replies/:emailId/done — close or reopen a request the user answered elsewhere. */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const { setDone } = vi.hoisted(() => ({ setDone: vi.fn() }));

vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        email: "user@example.com",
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
vi.mock("../billing/entitlement-guard.js", () => ({ requireAppAccess: vi.fn(async () => {}) }));
vi.mock("../mail/today-customer-replies.js", () => ({
  setCustomerReplyDone: setDone,
  setQuoteManualDeadline: vi.fn(),
  todayCustomerReplies: vi.fn(),
}));

import { inboxRoutes } from "../routes/inbox.js";

const headers = {
  authorization: `Bearer ${signToken({ userId: "user-1", email: "user@example.com" })}`,
};

async function patch(payload: Record<string, unknown>, auth: Record<string, string> = headers) {
  const app = Fastify();
  await app.register(inboxRoutes, { prefix: "/api/inbox" });
  return app.inject({
    method: "PATCH",
    url: "/api/inbox/customer-replies/mail-1/done",
    headers: auth,
    payload,
  });
}

beforeEach(() => {
  setDone.mockReset().mockResolvedValue(true);
});

describe("PATCH /api/inbox/customer-replies/:emailId/done", () => {
  it.each([true, false])("saves done=%s for the signed-in user", async (done) => {
    const res = await patch({ done });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ emailId: "mail-1", done });
    expect(setDone).toHaveBeenCalledWith("user-1", "mail-1", done);
  });

  it("answers 404 for mail that is not the user's or cannot be closed", async () => {
    setDone.mockResolvedValue(false);
    expect((await patch({ done: true })).statusCode).toBe(404);
  });

  it("refuses a missing flag and a caller who is not signed in", async () => {
    expect((await patch({})).statusCode).toBe(400);
    expect((await patch({ done: true }, {})).statusCode).toBe(401);
    expect(setDone).not.toHaveBeenCalled();
  });
});
