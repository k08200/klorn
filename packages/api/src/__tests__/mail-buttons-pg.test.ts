import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// "Draft reply" and "Add to calendar" on a mail, from the first tap to the end,
// for every plan: the real guards, routes, limits and tables. Only the model, the
// mail provider and Google Calendar are stubs. Skipped unless KLORN_TEST_PG_URL
// points at a database with the schema applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  process.env.SMART_ACTIONS_ENABLED = "true";
  process.env.DRAFT_MODEL = "claude-sonnet-5-6";
  return value;
});
const provider = vi.hoisted(() => ({ sendEmail: vi.fn() }));
const wall = vi.hoisted(() => ({ up: false }));
const model = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth.js")>()),
  requireAuth: async (request: { headers: Record<string, string>; userId?: string }) => {
    request.userId = request.headers["x-test-user"];
  },
  getUserId: (request: { headers: Record<string, string> }) => request.headers["x-test-user"],
}));
// Subscriber-only mode is a plan table without Free features: raised per test here.
vi.mock("../billing/stripe.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../billing/stripe.js")>();
  return {
    ...real,
    isHardPaywalled: (plan: string, role?: string) =>
      wall.up ? !real.isEntitled(plan, role) : real.isHardPaywalled(plan, role),
  };
});
vi.mock("../llm/openai.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/openai.js")>()),
  createCompletion: model.create,
}));
vi.mock("../event-parse.js", () => ({ parseEventText: vi.fn(async () => null) }));
vi.mock("../pim/calendar.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pim/calendar.js")>()),
  createEvent: vi.fn(async () => ({ error: "not connected" })),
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
import { sendEmailPayloadHash } from "../judge/attention-floor.js";
import { DailyCostCapExceededError } from "../llm/openai.js";
import { FREE_OWN_SEND_RECIPIENTS } from "../mail/free-send-count.js";
import { calendarRoutes } from "../routes/calendar.js";
import { registerEmailRepliesRoutes } from "../routes/email-replies.js";
import { smartActionsRoutes } from "../routes/smart-actions.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");
const created: string[] = [];
let app: FastifyInstance;
const DRAFT = "Friday at 3 works for me.";

async function seed(plan: "FREE" | "PRO", chatModel?: string) {
  const user = await prisma.user.create({
    data: {
      email: `buttons-${randomUUID()}@test.local`,
      plan,
      automationConfig: { create: { timezone: "Asia/Seoul" } },
      ...(chatModel ? { chatModel } : {}),
    },
  });
  created.push(user.id);
  await prisma.userToken.create({
    data: { userId: user.id, provider: "google", accessToken: "x", refreshToken: "x" },
  });
  const mail = await prisma.emailMessage.create({
    data: {
      userId: user.id,
      gmailId: `g-${randomUUID()}`,
      from: "Mina <mina@partner.example>",
      to: "me@test.local",
      subject: "Lunch",
      body: "Shall we meet on January 8, 2027 at 3pm?",
      receivedAt: new Date("2027-01-01T03:00:00Z"),
    },
  });
  return { userId: user.id, mailId: mail.id };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

const inject = (
  who: Seeded,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  payload?: object,
) =>
  app.inject({
    method,
    url: path,
    headers: { "x-test-user": who.userId },
    ...(payload ? { payload } : {}),
  });
const action = (who: Seeded, name: string, payload: object = {}) =>
  inject(who, "POST", `/api/smart-actions/emails/${who.mailId}/${name}`, payload);
const EVENT = { title: "Lunch", date: "2027-01-08", time: "15:00", durationMinutes: 60 };
const sendBody = (body = DRAFT) => ({
  body,
  payloadHash: sendEmailPayloadHash({ to: "mina@partner.example", subject: "Re: Lunch", body }),
});
const modelsAsked = () => model.create.mock.calls.map(([params]) => params.model);

beforeAll(async () => {
  if (!url) return;
  app = Fastify();
  await app.register(registerEmailRepliesRoutes, { prefix: "/api/email" });
  await app.register(smartActionsRoutes, { prefix: "/api/smart-actions" });
  await app.register(calendarRoutes, { prefix: "/api/calendar" });
  await app.ready();
});

beforeEach(() => {
  vi.stubEnv("FREE_OWN_SEND_ENABLED", "true");
  model.create.mockReset();
  model.create.mockImplementation(async () => ({ choices: [{ message: { content: DRAFT } }] }));
  provider.sendEmail.mockReset();
  provider.sendEmail.mockImplementation(async () => ({
    success: true,
    messageId: `sent-${randomUUID()}`,
  }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  wall.up = false;
});
afterAll(async () => {
  if (!url) return;
  await app.close();
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describePg("the two buttons on a mail", () => {
  it.each(["FREE", "PRO"] as const)("%s: draft, send, event, duplicate warning", async (plan) => {
    const who = await seed(plan);
    expect((await inject(who, "GET", `/api/smart-actions/emails/${who.mailId}`)).json()).toEqual({
      event: true,
    });

    const draft = await action(who, "reply-draft");
    expect(draft.statusCode, draft.body).toBe(200);
    expect(draft.json()).toMatchObject({
      to: "mina@partner.example",
      subject: "Re: Lunch",
      body: DRAFT,
    });
    expect(provider.sendEmail).not.toHaveBeenCalled();

    const sent = await action(who, "reply", sendBody());
    expect(sent.statusCode, sent.body).toBe(200);
    expect(provider.sendEmail).toHaveBeenCalledTimes(1);
    const receipts = await prisma.sendReceipt.findMany({ where: { userId: who.userId } });
    expect(receipts).toMatchObject([{ payloadHash: sendBody().payloadHash }]);
    // Free takes room in its day; Pro has no such limit.
    expect(await prisma.freeSendSlot.count({ where: { userId: who.userId } })).toBe(
      plan === "FREE" ? 1 : 0,
    );

    const proposal = await action(who, "event-proposal");
    expect(proposal.json().proposal).toMatchObject({ date: "2027-01-08", time: "15:00" });
    const saved = await action(who, "event", EVENT);
    expect(saved.statusCode, saved.body).toBe(200);
    const twice = await action(who, "event", EVENT);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().existing).toMatchObject([{ title: "Lunch" }]);
    expect(await prisma.calendarEvent.count({ where: { userId: who.userId } })).toBe(1);
  });

  it("Free drafts with the one model Free has, also after another was picked; Pro keeps its own", async () => {
    const free = await seed("FREE", "claude-opus-5-6");
    await action(free, "reply-draft");
    await inject(free, "POST", `/api/email/${free.mailId}/reply-draft`, { intent: "shorter" });
    expect(modelsAsked()).toEqual(["claude-haiku-5-5", "claude-haiku-5-5"]);
    model.create.mockClear();
    await action(await seed("PRO"), "reply-draft");
    expect(modelsAsked()).toEqual(["claude-sonnet-5-6"]);
  });

  it("the day's AI used up: a 429 with its code, not a fault", async () => {
    const who = await seed("FREE");
    model.create.mockRejectedValue(new DailyCostCapExceededError("full", "DAILY_COST_CAP_FREE"));
    for (const path of [
      `/api/smart-actions/emails/${who.mailId}/reply-draft`,
      `/api/email/${who.mailId}/reply-draft`,
    ]) {
      const res = await inject(who, "POST", path, {});
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe("DAILY_COST_CAP_FREE");
    }
  });

  it("a full day of sending: a 429, nothing leaves, no receipt", async () => {
    const who = await seed("FREE");
    await prisma.freeSendSlot.create({
      data: { userId: who.userId, recipients: FREE_OWN_SEND_RECIPIENTS },
    });
    const res = await action(who, "reply", sendBody());
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe("FREE_SEND_LIMIT");
    expect(provider.sendEmail).not.toHaveBeenCalled();
    expect(await prisma.sendReceipt.count({ where: { userId: who.userId } })).toBe(0);
  });

  it("other words than the ones shown are refused and take no room", async () => {
    const who = await seed("FREE");
    const res = await action(who, "reply", { ...sendBody(), body: "Something else" });
    expect(res.statusCode).toBe(412);
    expect(await prisma.freeSendSlot.count({ where: { userId: who.userId } })).toBe(0);
  });

  it("an account that must subscribe first is refused everywhere", async () => {
    const who = await seed("FREE");
    wall.up = true;
    const answers = [
      await inject(who, "GET", `/api/smart-actions/emails/${who.mailId}`),
      await action(who, "reply-draft"),
      await action(who, "reply", sendBody()),
      await action(who, "event-proposal"),
      await action(who, "event", EVENT),
      await inject(who, "POST", `/api/email/${who.mailId}/reply-draft`, {}),
      await inject(who, "DELETE", "/api/calendar/any"),
    ];
    expect(answers.map((res) => res.statusCode)).toEqual(answers.map(() => 403));
    expect(model.create).not.toHaveBeenCalled();
    expect(provider.sendEmail).not.toHaveBeenCalled();
  });
});

describePg("an own event by hand", () => {
  const BODY = {
    title: "Dentist",
    startTime: "2027-01-09T01:00:00.000Z",
    endTime: "2027-01-09T02:00:00.000Z",
  };

  it("Free adds, changes and deletes it", async () => {
    const who = await seed("FREE");
    const made = await inject(who, "POST", "/api/calendar", { ...BODY, attendees: [] });
    expect(made.statusCode, made.body).toBe(200);
    const path = `/api/calendar/${made.json().id}`;
    const changed = await inject(who, "PATCH", path, { title: "Dentist, later" });
    expect(changed.json().title).toBe("Dentist, later");
    expect((await inject(who, "DELETE", path)).statusCode).toBe(204);
  });

  it("with guests it stays Pro, on adding and on changing", async () => {
    const who = await seed("FREE");
    const guests = { attendees: ["mina@partner.example"] };
    const refused = await inject(who, "POST", "/api/calendar", { ...BODY, ...guests });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe("ENTITLEMENT_REQUIRED");
    const made = await inject(who, "POST", "/api/calendar", BODY);
    const path = `/api/calendar/${made.json().id}`;
    for (const body of [guests, { sendInvites: true }]) {
      expect((await inject(who, "PATCH", path, body)).statusCode).toBe(403);
    }
    expect(await prisma.calendarEvent.count({ where: { userId: who.userId } })).toBe(1);
  });
});
