/**
 * Every plan times every feature, over the real routes and their real guards. The
 * handlers are replaced by an "ok": what is asked here is who gets that far, and
 * how often. A guard taken off a route, or put on the wrong one, fails here.
 */

import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  process.env.PAYWALL_ENABLED = "true";
  return {
    user: { id: "u1", plan: "FREE", role: "USER" } as Record<string, unknown>,
    used: new Map<string, number>(),
    tool: "send_email",
    answer: 200,
  };
});

vi.mock("../auth.js", async (original) => ({
  ...(await original<typeof import("../auth.js")>()),
  requireAuth: async (request: { userId?: string }) => {
    request.userId = "u1";
  },
  getUserId: () => "u1",
}));
vi.mock("../routes/cohort-gate.js", async (original) => ({
  ...(await original<typeof import("../routes/cohort-gate.js")>()),
  cohortGate: () => async () => {},
}));
vi.mock("../routes/dark-route-gate.js", async (original) => ({
  ...(await original<typeof import("../routes/dark-route-gate.js")>()),
  darkRouteGate: () => async () => {},
}));
vi.mock("../db.js", () => {
  const model = {
    findUnique: async () => null,
    findFirst: async () => null,
    findMany: async () => [],
    count: async () => 0,
    deleteMany: async () => ({ count: 0 }),
  };
  const prisma = new Proxy(
    {
      user: { ...model, findUnique: async () => ({ ...state.user }) },
      pendingAction: { ...model, findFirst: async () => ({ toolName: state.tool }) },
      weeklyTaste: {
        ...model,
        updateMany: async ({ where }: { where: { kind: string } }) => {
          state.used.set(where.kind, (state.used.get(where.kind) ?? 1) - 1);
          return { count: 1 };
        },
      },
      // The one conditional write of billing/weekly-taste.ts.
      $queryRaw: async (_sql: unknown, _user: string, _week: string, kind: string, max: number) => {
        const used = state.used.get(kind) ?? 0;
        if (used >= max) return [];
        state.used.set(kind, used + 1);
        return [{ used: used + 1 }];
      },
    } as Record<string, unknown>,
    { get: (target, name) => target[name as string] ?? model },
  );
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: {} };
});

let app: FastifyInstance;
beforeAll(async () => {
  const { registerApiRoutes } = await import("../register-api-routes.js");
  app = Fastify();
  app.addHook("onRoute", (route) => {
    // Bodies are not what is asked.
    route.schema = undefined;
    route.handler = async (_request, reply) => reply.code(state.answer).send({ ok: true });
  });
  await registerApiRoutes(app);
}, 60_000);
afterAll(() => app.close());
beforeEach(() => {
  vi.stubEnv("PLANS_V2_ENABLED", "true");
  Object.assign(state.user, { plan: "FREE", role: "USER" });
  state.used.clear();
  state.tool = "send_email";
  state.answer = 200;
});

const call = async (route: string) => {
  const [method, url] = route.split(" ");
  const res = await app.inject({ method: method as "GET", url });
  return { status: res.statusCode, body: res.json() };
};

const OPEN_ON_FREE = [
  "POST /api/email/send",
  "POST /api/email/m1/reply",
  "POST /api/email/m1/gmail-draft",
  "POST /api/email/m1/summarize",
  "POST /api/smart-actions/emails/m1/reply",
  "POST /api/calendar",
  "PATCH /api/calendar/e1",
  "DELETE /api/calendar/e1",
  "POST /api/calendar/e1/rsvp",
  "GET /api/commitments/c1/path",
  "POST /api/keys",
  "POST /api/chat/pending-actions/a1/approve",
  "POST /api/email/senders/unsubscribe",
];

const TASTES: [string, string, number][] = [
  ["POST /api/email/m1/reply-draft", "reply_draft", 10],
  ["POST /api/email/m1/reply-options", "reply_draft", 10],
  ["POST /api/email/m1/suggested-replies?ask=1", "reply_draft", 10],
  ["POST /api/email/m1/answer-choices?ask=1", "reply_draft", 10],
  ["POST /api/email/compose-draft", "reply_draft", 10],
  ["POST /api/smart-actions/emails/m1/reply-draft", "reply_draft", 10],
  ["POST /api/chat/conversations/c1/messages", "question", 15],
  ["POST /api/smart-actions/emails/m1/event", "from_mail", 5],
  ["POST /api/commitments/c1/path/steps/0/materialize", "from_mail", 5],
  ["POST /api/commitments/c1/path/materialize-all", "from_mail", 5],
  ["GET /api/email/m1/thread-brief?ask=1", "summary", 5],
  ["GET /api/email/m1/sender-dossier?ask=1", "summary", 5],
];

const NOT_ON_FREE = [
  "GET /api/skills",
  "GET /api/playbooks",
  "POST /api/email/rules/compile",
  "POST /api/auth/google/link-calendar",
  "POST /api/drive/google/link",
];

const PAID = ["PRO", "TEAM", "MAX", "ENTERPRISE"];

describe("Free under the new plans", () => {
  it.each(OPEN_ON_FREE)("%s is open", async (route) => {
    expect((await call(route)).status).toBe(200);
    expect(state.used.size).toBe(0);
  });

  it.each(TASTES)("%s: a taste of %s, %i a week", async (route, kind, limit) => {
    for (let i = 0; i < limit; i++) expect((await call(route)).status).toBe(200);
    const last = await call(route);
    expect(last.status).toBe(403);
    expect(last.body).toMatchObject({ code: "WEEKLY_TASTE_USED", kind, limit });
    expect(last.body.error).toMatch(/next week.*Pro/);
    expect(new Date(last.body.resetsAt).getUTCDay()).toBe(1);
  });

  it.each(NOT_ON_FREE)("%s needs Pro", async (route) => {
    const res = await call(route);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ENTITLEMENT_REQUIRED");
  });

  it("does not count work that failed, nor what the page asked by itself", async () => {
    state.answer = 503;
    await call("POST /api/email/m1/reply-draft");
    await vi.waitFor(() => expect(state.used.get("reply_draft")).toBe(0));
    state.answer = 200;
    await call("POST /api/email/m1/answer-choices");
    await call("GET /api/email/m1/thread-brief");
    expect(state.used.get("reply_draft")).toBe(0);
    expect(state.used.has("summary")).toBe(false);
  });

  it("approves a mail and an event, and nothing else an agent proposes", async () => {
    state.tool = "create_event";
    expect((await call("POST /api/chat/pending-actions/a1/approve")).status).toBe(200);
    state.tool = "notion_page";
    expect((await call("POST /api/chat/pending-actions/a1/approve")).status).toBe(403);
  });
});

describe.each(PAID)("%s", (plan) => {
  it("has everything, uncounted", async () => {
    state.user.plan = plan;
    const routes = [...OPEN_ON_FREE, ...TASTES.map(([route]) => route), ...NOT_ON_FREE];
    for (const route of routes) {
      expect([route, (await call(route)).status]).toEqual([route, 200]);
    }
    expect(state.used.size).toBe(0);
  });
});

it("an admin on Free has everything", async () => {
  state.user.role = "ADMIN";
  for (const route of [...TASTES.map(([r]) => r), ...NOT_ON_FREE]) {
    expect([route, (await call(route)).status]).toEqual([route, 200]);
  }
  expect(state.used.size).toBe(0);
});

describe("while PLANS_V2_ENABLED is closed", () => {
  beforeEach(() => vi.stubEnv("PLANS_V2_ENABLED", "false"));

  it("Free gets the refusals it always got, and chat stays open", async () => {
    const chat = "POST /api/chat/conversations/c1/messages";
    const free = ["POST /api/email/senders/unsubscribe", chat];
    const paid = [...OPEN_ON_FREE, ...TASTES.map(([route]) => route), ...NOT_ON_FREE].filter(
      (route) => !free.includes(route),
    );
    for (const route of paid) {
      const res = await call(route);
      expect([route, res.status, res.body.code]).toEqual([route, 403, "ENTITLEMENT_REQUIRED"]);
    }
    for (const route of free) expect((await call(route)).status).toBe(200);
    expect(state.used.size).toBe(0);
  });
});
