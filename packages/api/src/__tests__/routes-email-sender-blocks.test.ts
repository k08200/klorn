/**
 * docs/design/mail-cleanup-actions.md (PR4): the /api/email/senders/blocks routes.
 *   - while SENDER_BLOCK_ENABLED (or either clean-up flag it needs) is off, every
 *     route is Fastify's default 404, even unauthenticated; in cohort mode only
 *     the cohort gets in;
 *   - the envelope { success, data?, error?, code? };
 *   - a mail or block id of another user is a 404 exactly like a missing one;
 *   - a public mailbox domain and the user's own address are refused;
 *   - apply-to-existing is on unless unticked, and a background run answers 202.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const m = vi.hoisted(() => ({
  list: vi.fn(async () => []),
  preview: vi.fn(),
  valueFor: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("../mail/sender-blocks.js", () => ({
  listSenderBlocks: m.list,
  previewSenderBlock: m.preview,
  blockValueFor: m.valueFor,
  createSenderBlock: m.create,
  removeSenderBlock: m.remove,
}));
vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        email: "t@example.com",
        role: "USER",
        sessionsInvalidatedAt: null,
      })),
    },
    device: {
      findUnique: vi.fn(async () => ({
        id: "d1",
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const TOKEN = signToken({ userId: "user-1", email: "t@example.com" });
const auth = () => ({ authorization: `Bearer ${TOKEN}` });
const BASE = "/api/email/senders/blocks";

const BLOCK = {
  id: "blk-1",
  scope: "SENDER",
  value: "news@shop.example",
  mode: "SPAM",
  source: "UI",
  appliedCount: 0,
  lastAppliedAt: null,
  createdAt: "2026-12-05T00:00:00.000Z",
};

async function buildApp() {
  const { emailSenderBlockRoutes } = await import("../routes/email-sender-blocks.js");
  const app = Fastify();
  await app.register(emailSenderBlockRoutes, { prefix: BASE });
  return app;
}

function allOn() {
  vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
  vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
  vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
}

beforeEach(() => {
  vi.clearAllMocks();
  allOn();
  m.valueFor.mockResolvedValue({ ok: true, value: "news@shop.example" });
  m.create.mockResolvedValue({ ok: true, block: BLOCK, existing: null });
  m.remove.mockResolvedValue({ ok: true, restoring: 0 });
});
afterEach(() => vi.unstubAllEnvs());

const ROUTES: Array<[string, string, unknown]> = [
  ["GET", BASE, undefined],
  ["POST", `${BASE}/preview`, { emailId: "e1" }],
  ["POST", BASE, { scope: "SENDER", emailId: "e1" }],
  ["DELETE", `${BASE}/blk-1`, undefined],
];

describe("flags", () => {
  it.each([
    "SENDER_BLOCK_ENABLED",
    "MAIL_CLEANUP_ENABLED",
    "MAIL_SPAM_ACTIONS_ENABLED",
  ])("with %s off every route is Fastify's default 404, even unauthenticated", async (flag) => {
    vi.stubEnv(flag, "");
    const app = await buildApp();
    for (const [method, url, payload] of ROUTES) {
      const res = await app.inject({ method: method as never, url, payload: payload as never });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        message: `Route ${method}:${url} not found`,
        error: "Not Found",
        statusCode: 404,
      });
    }
    expect(m.list).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("in cohort mode answers only the cohort", async () => {
    vi.stubEnv("SENDER_BLOCK_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    const app = await buildApp();
    const out = await app.inject({ method: "GET", url: BASE, headers: auth() });
    expect(out.statusCode).toBe(404);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-1");
    const inside = await app.inject({ method: "GET", url: BASE, headers: auth() });
    expect(inside.statusCode).toBe(200);
  });

  it("needs authentication once live", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.statusCode).toBe(401);
  });
});

describe("GET /", () => {
  it("lists the caller's blocks in the envelope", async () => {
    m.list.mockResolvedValue([BLOCK] as never);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: BASE, headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, data: { blocks: [BLOCK] } });
    expect(m.list).toHaveBeenCalledWith("user-1");
  });
});

describe("POST /preview", () => {
  it("answers both choices for one of the caller's mails", async () => {
    const preview = {
      sender: { value: "news@shop.example", count: 3, truncated: false, blockId: null },
      domain: { value: "shop.example", count: 7, truncated: false, blockId: null },
    };
    m.preview.mockResolvedValue({ ok: true, preview });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: auth(),
      payload: { emailId: "e1" },
    });
    expect(res.json()).toEqual({ success: true, data: preview });
    expect(m.preview).toHaveBeenCalledWith("user-1", { emailId: "e1" });
  });

  it("is a 404 for a mail that is not the caller's, like a missing one", async () => {
    m.preview.mockResolvedValue({ ok: false, refused: "NOT_FOUND" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/preview`,
      headers: auth(),
      payload: { emailId: "someone-elses" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: "Not found.", code: "NOT_FOUND" });
  });

  it("wants exactly one of a value or a mail id", async () => {
    const app = await buildApp();
    for (const payload of [{}, { value: "a@b.example", emailId: "e1" }]) {
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/preview`,
        headers: auth(),
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("INVALID_REQUEST");
    }
    expect(m.preview).not.toHaveBeenCalled();
  });
});

describe("POST /", () => {
  it("blocks the sender of a mail, Spam and apply-to-existing by default", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: auth(),
      payload: { scope: "SENDER", emailId: "e1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, data: { block: BLOCK, existing: null } });
    expect(m.valueFor).toHaveBeenCalledWith("user-1", "SENDER", { scope: "SENDER", emailId: "e1" });
    expect(m.create).toHaveBeenCalledWith({
      userId: "user-1",
      scope: "SENDER",
      value: "news@shop.example",
      mode: "SPAM",
      source: "UI",
      applyToExisting: true,
    });
  });

  it("keeps the mode and an unticked apply-to-existing", async () => {
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: BASE,
      headers: auth(),
      payload: { scope: "DOMAIN", value: "shop.example", mode: "ARCHIVE", applyToExisting: false },
    });
    expect(m.create).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "ARCHIVE", applyToExisting: false }),
    );
  });

  it("answers 202 when existing mail runs in the background", async () => {
    m.create.mockResolvedValue({
      ok: true,
      block: BLOCK,
      existing: { batchId: "b1", status: "RUNNING", requested: 340, succeeded: 0, failed: [] },
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: auth(),
      payload: { scope: "SENDER", emailId: "e1" },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().data.existing.status).toBe("RUNNING");
  });

  it.each([
    ["PUBLIC_DOMAIN", 400],
    ["OWN_ADDRESS", 400],
    ["INVALID_VALUE", 400],
    ["NOT_FOUND", 404],
  ])("refuses %s with %i and writes nothing", async (refused, status) => {
    m.valueFor.mockResolvedValue({ ok: false, refused });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: auth(),
      payload: { scope: "DOMAIN", value: "gmail.com" },
    });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toMatchObject({ success: false, code: refused });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("refuses an unknown scope or mode at the schema", async () => {
    const app = await buildApp();
    for (const payload of [
      { scope: "EVERYONE", value: "a@b.example" },
      { scope: "SENDER", value: "a@b.example", mode: "DELETE_FOREVER" },
    ]) {
      const res = await app.inject({ method: "POST", url: BASE, headers: auth(), payload });
      expect(res.statusCode).toBe(400);
    }
    expect(m.create).not.toHaveBeenCalled();
  });

  it("answers 409 at the block cap", async () => {
    m.create.mockResolvedValue({ ok: false, refused: "TOO_MANY_BLOCKS" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: auth(),
      payload: { scope: "SENDER", value: "news@shop.example" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("TOO_MANY_BLOCKS");
  });
});

describe("DELETE /:id", () => {
  it("unblocks, and restores in the background only when asked", async () => {
    const app = await buildApp();
    const plain = await app.inject({ method: "DELETE", url: `${BASE}/blk-1`, headers: auth() });
    expect(plain.statusCode).toBe(200);
    expect(plain.json()).toEqual({
      success: true,
      data: { id: "blk-1", removed: true, restoring: 0 },
    });
    expect(m.remove).toHaveBeenLastCalledWith("user-1", "blk-1", { restoreMoved: false });

    m.remove.mockResolvedValue({ ok: true, restoring: 2 });
    const restored = await app.inject({
      method: "DELETE",
      url: `${BASE}/blk-1?restoreMoved=true`,
      headers: auth(),
    });
    expect(restored.statusCode).toBe(202);
    expect(m.remove).toHaveBeenLastCalledWith("user-1", "blk-1", { restoreMoved: true });
  });

  it("is a 404 for another user's block, like a missing one", async () => {
    m.remove.mockResolvedValue({ ok: false });
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: `${BASE}/theirs`, headers: auth() });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: "Not found.", code: "NOT_FOUND" });
  });
});
