/**
 * What the user sees and decides about auto-tidy (mail/auto-tidy-review.ts), and
 * its routes: hidden while the flag is off, another user's id is a 404, a restore
 * keeps the sender, and three restores in a day turn it off.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const db = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(async () => ({
      id: "u1",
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
  automationConfig: {
    findUnique: vi.fn(),
    upsert: vi.fn(async (_args: unknown) => ({})),
    updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
  },
  emailMessage: { count: vi.fn(async () => 3), findMany: vi.fn(async () => [{ subject: "Hi" }]) },
  mailTidySender: {
    findMany: vi.fn(async (): Promise<unknown[]> => []),
    updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
    upsert: vi.fn(async (_args: unknown) => ({})),
  },
  mailActionItem: {
    findMany: vi.fn(async (): Promise<unknown[]> => []),
    findFirst: vi.fn(async (): Promise<unknown> => null),
  },
  mailActionBatch: { count: vi.fn(async () => 1) },
}));
const undoMailBatch = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: db, db }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/mail-action-undo.js", () => ({ undoMailBatch }));

import { mailTidyRoutes } from "../routes/mail-tidy.js";

const headers = {
  authorization: `Bearer ${signToken({ userId: "u1", email: "t@example.com" })}`,
};
const BASE = "/api/email/tidy";
const SETTINGS_ON = {
  autoTidyPromotions: true,
  autoTidyPromotionsAt: new Date(0),
  autoTidyCodes: true,
  autoTidyCodesAt: new Date(0),
  autoTidyStoppedAt: null,
};
const sender = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  address: `${id}@shop.example`,
  displayName: null,
  topic: "shopping",
  readByUser: false,
  choice: null,
  ...over,
});

async function call(method: "GET" | "PUT" | "POST", path = "", payload?: object, auth = true) {
  const app = Fastify();
  await app.register(mailTidyRoutes, { prefix: BASE });
  const res = await app.inject({
    method,
    url: `${BASE}${path}`,
    ...(auth ? { headers } : {}),
    ...(payload ? { payload } : {}),
  });
  await app.close();
  return { status: res.statusCode, body: res.json() };
}

beforeEach(() => {
  vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "true");
  db.automationConfig.findUnique.mockReset().mockResolvedValue(SETTINGS_ON);
  db.automationConfig.upsert.mockClear();
  db.automationConfig.updateMany.mockClear();
  db.mailTidySender.findMany.mockReset().mockResolvedValue([]);
  db.mailTidySender.updateMany.mockReset().mockResolvedValue({ count: 1 });
  db.mailTidySender.upsert.mockClear();
  db.mailActionItem.findFirst.mockReset().mockResolvedValue(null);
  db.mailActionBatch.count.mockReset().mockResolvedValue(1);
  undoMailBatch.mockReset().mockResolvedValue({ kind: "done", restored: 1, failed: [], late: 0 });
});
afterEach(() => vi.unstubAllEnvs());

describe("the flag", () => {
  it.each([
    ["off", ""],
    ["open to others", "cohort"],
  ])("%s: 404", async (_name, value) => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", value);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    expect((await call("GET")).status).toBe(404);
  });

  it("on: needs a session", async () => {
    expect((await call("GET", "", undefined, false)).status).toBe(401);
  });
});

describe("the overview", () => {
  it("asks about unclear and often-opened senders, lists the rest with what happens", async () => {
    db.mailTidySender.findMany.mockResolvedValue([
      sender("shop"),
      sender("research", { topic: "finance" }),
      sender("opened", { readByUser: true }),
      sender("kept", { choice: "KEEP" }),
      sender("chosen", { topic: "finance", choice: "DELETE" }),
    ]);
    const { data } = (await call("GET")).body;
    expect(data.questions.map((q: { id: string }) => q.id)).toEqual(["research", "opened"]);
    expect(data.questions[0]).toMatchObject({ count: 3, subjects: ["Hi"] });
    expect(data.senders.map((s: { id: string; action: string }) => [s.id, s.action])).toEqual([
      ["shop", "DELETE"],
      ["kept", "KEEP"],
      ["chosen", "DELETE"],
    ]);
  });

  it("asks nothing while the switch is off", async () => {
    db.automationConfig.findUnique.mockResolvedValue(null);
    db.mailTidySender.findMany.mockResolvedValue([sender("research", { topic: "finance" })]);
    const { data } = (await call("GET")).body;
    expect(data.settings).toEqual({ promotions: false, codes: false });
    expect(data.questions).toEqual([]);
  });
});

describe("the switches", () => {
  const saved = () =>
    (db.automationConfig.upsert.mock.calls[0]?.[0] as { update: Record<string, unknown> }).update;

  it("turning one on starts its own time and leaves the other alone", async () => {
    db.automationConfig.findUnique.mockResolvedValue(null);
    const res = await call("PUT", "/settings", { promotions: true });
    expect(res.body.data).toEqual({ promotions: true, codes: false });
    expect(saved()).toEqual({
      autoTidyPromotions: true,
      autoTidyPromotionsAt: expect.any(Date),
      autoTidyStoppedAt: null,
    });
  });

  it("saving on again does not move the start", async () => {
    await call("PUT", "/settings", { promotions: true });
    expect(saved()).toEqual({ autoTidyPromotions: true, autoTidyStoppedAt: null });
  });

  it.each([[{}], [{ promotions: "yes please" }]])("refuses %j", async (body) => {
    expect((await call("PUT", "/settings", body)).status).toBe(400);
  });
});

describe("a sender's answer", () => {
  it("is stored with its time, for the caller's sender only", async () => {
    expect((await call("POST", "/senders/s1", { choice: "DELETE" })).status).toBe(200);
    expect(db.mailTidySender.updateMany).toHaveBeenCalledWith({
      where: { id: "s1", userId: "u1" },
      data: { choice: "DELETE", choiceAt: expect.any(Date) },
    });
    db.mailTidySender.updateMany.mockResolvedValue({ count: 0 });
    expect((await call("POST", "/senders/other", { choice: "KEEP" })).status).toBe(404);
  });
});

describe("restore", () => {
  const item = (reason: string) => ({
    reason,
    senderAddress: "deals@shop.example",
    senderName: "Shop",
  });

  it("is a 404 for a batch auto-tidy did not make", async () => {
    expect((await call("POST", "/moved/b1/restore")).status).toBe(404);
    expect(undoMailBatch).not.toHaveBeenCalled();
  });

  it("keeps the sender of a promotion from then on", async () => {
    db.mailActionItem.findFirst.mockResolvedValue(item("promotion"));
    const res = await call("POST", "/moved/b1/restore");
    expect(res.body.data).toEqual({ keptSender: true, stopped: false });
    expect(db.mailTidySender.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { choice: "KEEP", choiceAt: expect.any(Date) } }),
    );
  });

  it("a restored code says nothing about its sender", async () => {
    db.mailActionItem.findFirst.mockResolvedValue(item("code"));
    expect((await call("POST", "/moved/b1/restore")).body.data.keptSender).toBe(false);
    expect(db.mailTidySender.upsert).not.toHaveBeenCalled();
  });

  it.each([
    "promotion",
    "code",
  ])("the third in 24 hours turns both switches off and says when: %s", async (reason) => {
    db.mailActionItem.findFirst.mockResolvedValue(item(reason));
    db.mailActionBatch.count.mockResolvedValue(3);
    expect((await call("POST", "/moved/b1/restore")).body.data.stopped).toBe(true);
    expect(db.automationConfig.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
      data: {
        autoTidyPromotions: false,
        autoTidyCodes: false,
        autoTidyStoppedAt: expect.any(Date),
      },
    });
    // Every restore counts, whatever it was: the count names no reason.
    expect(db.mailActionBatch.count).toHaveBeenCalledWith({
      where: { userId: "u1", source: "AUTOMATION", undoneAt: { gte: expect.any(Date) } },
    });
  });

  it("the overview says that it stopped; only turning a switch on clears it", async () => {
    const stoppedAt = new Date("2026-12-24T10:00:00Z");
    db.automationConfig.findUnique.mockResolvedValue({
      ...SETTINGS_ON,
      autoTidyPromotions: false,
      autoTidyCodes: false,
      autoTidyStoppedAt: stoppedAt,
    });
    expect((await call("GET")).body.data).toMatchObject({
      settings: { promotions: false, codes: false },
      stoppedAt: stoppedAt.toISOString(),
    });
    await call("PUT", "/settings", { codes: false });
    const [off] = db.automationConfig.upsert.mock.calls.map(
      ([args]) => (args as { update: object }).update,
    );
    expect(off).not.toHaveProperty("autoTidyStoppedAt");
  });

  it.each([
    ["refused", { kind: "refused", code: "UNDO_EXPIRED" }, 409],
    ["not done by the provider", { kind: "done", restored: 0, failed: [{}], late: 0 }, 502],
  ])("%s: says so and changes nothing", async (_name, outcome, status) => {
    db.mailActionItem.findFirst.mockResolvedValue(item("promotion"));
    undoMailBatch.mockResolvedValue(outcome);
    expect((await call("POST", "/moved/b1/restore")).status).toBe(status);
    expect(db.mailTidySender.upsert).not.toHaveBeenCalled();
  });
});
