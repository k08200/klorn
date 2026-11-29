/**
 * The consent routes run the REAL requireAuth (routes-autonomy-grants.test.ts
 * mocks it to test the handlers): with no session token, nothing reaches the
 * store. Approving who Klorn may answer unattended is the user's alone
 * (epic #1844), so an unauthenticated or API-key caller must be refused.
 */

import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  grantContact: vi.fn(),
  revokeGrant: vi.fn(),
  listActiveReplyGrants: vi.fn(),
  currentInboxAddress: vi.fn(),
}));
vi.mock("../agentcore/autonomy-grants.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agentcore/autonomy-grants.js")>()),
  ...store,
}));
vi.mock("../agentcore/autonomy-suggestions.js", () => ({ loadSuggestions: vi.fn() }));
vi.mock("../notify/autonomy-notices.js", () => ({ noteGrantCreated: vi.fn() }));

let app: ReturnType<typeof Fastify>;
beforeAll(async () => {
  const { autonomyGrantRoutes } = await import("../routes/autonomy-grants.js");
  app = Fastify();
  await app.register(autonomyGrantRoutes, { prefix: "/api/autonomy" });
});
afterAll(async () => {
  await app.close();
});

describe("/api/autonomy/contacts requires a session", () => {
  for (const [method, url] of [
    ["GET", "/api/autonomy/contacts"],
    ["POST", "/api/autonomy/contacts"],
    ["DELETE", "/api/autonomy/contacts/g-1"],
  ] as const) {
    it(`${method} ${url} is 401 without a token`, async () => {
      const res = await app.inject({
        method,
        url,
        ...(method === "POST" ? { payload: { address: "jane@example.com" } } : {}),
      });
      expect(res.statusCode).toBe(401);
    });

    it(`${method} ${url} is 401 with an API-key-shaped bearer`, async () => {
      const res = await app.inject({
        method,
        url,
        headers: { authorization: "Bearer klorn_sk_live_not_a_session" },
        ...(method === "POST" ? { payload: { address: "jane@example.com" } } : {}),
      });
      expect(res.statusCode).toBe(401);
    });
  }

  it("never touched the store", () => {
    for (const fn of Object.values(store)) expect(fn).not.toHaveBeenCalled();
  });
});
