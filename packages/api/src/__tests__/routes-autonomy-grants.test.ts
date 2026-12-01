/**
 * /api/autonomy/contacts (epic #1844, "per-contact consent"): list approvals and
 * suggestions, approve one contact (bell notice on a new approval), revoke.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../auth.js", () => ({
  requireAuth: async () => {},
  getUserId: () => "u1",
}));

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
const loadSuggestions = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-suggestions.js", () => ({ loadSuggestions }));
const listReplyInboxes = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-inboxes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agentcore/autonomy-inboxes.js")>()),
  listReplyInboxes,
}));
const autoSendStatus = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/auto-send-status.js", () => ({ autoSendStatus }));
const noteGrantCreated = vi.hoisted(() => vi.fn());
vi.mock("../notify/autonomy-notices.js", () => ({ noteGrantCreated }));
vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

import {
  InboxAddressUnknownError,
  InvalidGrantAddressError,
  NeverAnsweredAddressError,
} from "../agentcore/autonomy-grants.js";

async function build() {
  const { autonomyGrantRoutes } = await import("../routes/autonomy-grants.js");
  const app = Fastify();
  await app.register(autonomyGrantRoutes, { prefix: "/api/autonomy" });
  return app;
}

let app: Awaited<ReturnType<typeof build>>;
beforeEach(async () => {
  for (const fn of [
    ...Object.values(store),
    loadSuggestions,
    noteGrantCreated,
    listReplyInboxes,
    autoSendStatus,
  ]) {
    fn.mockReset();
  }
  store.currentInboxAddress.mockResolvedValue("me@mine.test");
  listReplyInboxes.mockResolvedValue([
    { inbox: "primary", address: "me@mine.test", status: "ready", connections: ["primary"] },
  ]);
  autoSendStatus.mockResolvedValue("on");
  app = await build();
});
afterEach(async () => {
  await app.close();
});

describe("GET /api/autonomy/contacts", () => {
  it("lists active approvals and suggestions", async () => {
    store.listActiveReplyGrants.mockResolvedValue([
      {
        id: "g-1",
        inbox: "primary",
        inboxAddress: "me@mine.test",
        address: "jane@example.com",
        grantedAt: new Date("2026-11-29T00:00:00Z"),
        grantedVia: "SUGGESTION",
        expiresAt: null,
      },
    ]);
    loadSuggestions.mockResolvedValue([
      { inbox: "primary", address: "bob@example.com", sends: 3, authored: 1 },
    ]);
    const res = await app.inject({ method: "GET", url: "/api/autonomy/contacts" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      grants: [
        {
          id: "g-1",
          inbox: "primary",
          inboxAddress: "me@mine.test",
          address: "jane@example.com",
          grantedAt: "2026-11-29T00:00:00.000Z",
          grantedVia: "SUGGESTION",
          expiresAt: null,
          inEffect: true,
        },
      ],
      suggestions: [{ inbox: "primary", address: "bob@example.com", sends: 3, authored: 1 }],
      inboxes: [{ inbox: "primary", address: "me@mine.test", status: "ready" }],
      autoSend: "on",
    });
    expect(store.listActiveReplyGrants).toHaveBeenCalledWith("u1");
    expect(loadSuggestions).toHaveBeenCalledWith("u1");
  });
});

describe("GET /api/autonomy/contacts: what is really in effect", () => {
  const grant = (over: Record<string, unknown>) => ({
    id: "g",
    inbox: "primary",
    inboxAddress: "me@mine.test",
    address: "jane@example.com",
    grantedAt: new Date("2026-11-29T00:00:00Z"),
    grantedVia: "SETTINGS",
    expiresAt: null,
    ...over,
  });

  it("marks an approval pinned to another account, or to a gone inbox, as not in effect", async () => {
    store.listActiveReplyGrants.mockResolvedValue([
      grant({ id: "ok" }),
      grant({ id: "swapped", inboxAddress: "previous@mine.test" }),
      grant({ id: "gone", inbox: "lia-gone", inboxAddress: "work@corp.test" }),
    ]);
    loadSuggestions.mockResolvedValue([]);
    const res = await app.inject({ method: "GET", url: "/api/autonomy/contacts" });
    const grants = res.json().grants as { id: string; inEffect: boolean }[];
    expect(grants.map((g) => [g.id, g.inEffect])).toEqual([
      ["ok", true],
      ["swapped", false],
      ["gone", false],
    ]);
  });

  it("marks nothing in effect on an inbox that needs reconnecting (it cannot send)", async () => {
    listReplyInboxes.mockResolvedValue([
      { inbox: "primary", address: "me@mine.test", status: "reconnect", connections: ["primary"] },
    ]);
    store.listActiveReplyGrants.mockResolvedValue([grant({})]);
    loadSuggestions.mockResolvedValue([]);
    const res = await app.inject({ method: "GET", url: "/api/autonomy/contacts" });
    expect(res.json().grants[0].inEffect).toBe(false);
  });

  it("says whether automatic sending is on, paused, or not in the plan", async () => {
    store.listActiveReplyGrants.mockResolvedValue([]);
    loadSuggestions.mockResolvedValue([]);
    for (const status of ["on", "paused", "plan", "org"]) {
      autoSendStatus.mockResolvedValue(status);
      const res = await app.inject({ method: "GET", url: "/api/autonomy/contacts" });
      expect(res.json().autoSend).toBe(status);
    }
    expect(autoSendStatus).toHaveBeenCalledWith("u1");
  });
});

describe("POST /api/autonomy/contacts", () => {
  it("approves one contact for the user, on the primary inbox by default, and rings the bell", async () => {
    store.grantContact.mockResolvedValue({ id: "g-new", created: true });
    const res = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "Jane <Jane@Example.com>", via: "SUGGESTION" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ success: true, grantId: "g-new", created: true });
    expect(store.grantContact).toHaveBeenCalledWith({
      userId: "u1",
      grantedBy: "u1",
      inbox: "primary",
      address: "Jane <Jane@Example.com>",
      via: "SUGGESTION",
    });
    expect(noteGrantCreated).toHaveBeenCalledWith("u1", {
      address: "jane@example.com",
      inboxAddress: "me@mine.test",
    });
  });

  it("returns the existing approval without a second bell", async () => {
    store.grantContact.mockResolvedValue({ id: "g-active", created: false });
    const res = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "jane@example.com", inbox: "lia-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(store.grantContact.mock.calls[0]?.[0]).toMatchObject({
      inbox: "lia-1",
      via: "SETTINGS",
    });
    expect(noteGrantCreated).not.toHaveBeenCalled();
  });

  it("rejects a domain or malformed address with a clear message", async () => {
    store.grantContact.mockRejectedValue(new InvalidGrantAddressError());
    const res = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "@example.com" },
    });
    expect(res.statusCode).toBe(400);
    // A fixed code: the web app translates it.
    expect(res.json()).toMatchObject({ success: false, code: "INVALID_ADDRESS" });
  });

  it("rejects an address Klorn never answers", async () => {
    store.grantContact.mockRejectedValue(new NeverAnsweredAddressError());
    const res = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "me@mine.test" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ success: false, code: "NEVER_ANSWERED" });
    expect(noteGrantCreated).not.toHaveBeenCalled();
  });

  it("rejects an inbox that is not the user's or has no known address", async () => {
    store.grantContact.mockRejectedValue(new InboxAddressUnknownError());
    const res = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "jane@example.com", inbox: "someone-elses" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ success: false, code: "INBOX_UNAVAILABLE" });
  });

  it("never lets the client choose who granted it, and refuses unknown sources", async () => {
    store.grantContact.mockResolvedValue({ id: "g-new", created: false });
    // Unknown fields are stripped by the schema: the grantor is always the session user.
    const extra = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "jane@example.com", grantedBy: "someone-else", userId: "u2" },
    });
    expect(extra.statusCode).toBe(200);
    expect(store.grantContact.mock.calls[0]?.[0]).toMatchObject({ userId: "u1", grantedBy: "u1" });
    const via = await app.inject({
      method: "POST",
      url: "/api/autonomy/contacts",
      payload: { address: "jane@example.com", via: "AGENT" },
    });
    expect(via.statusCode).toBe(400);
    expect(store.grantContact).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE /api/autonomy/contacts/:id", () => {
  it("revokes the user's approval", async () => {
    store.revokeGrant.mockResolvedValue(true);
    const res = await app.inject({ method: "DELETE", url: "/api/autonomy/contacts/g-1" });
    expect(res.statusCode).toBe(200);
    expect(store.revokeGrant).toHaveBeenCalledWith({ userId: "u1", grantId: "g-1" });
  });

  it("is 404 when nothing active matched", async () => {
    store.revokeGrant.mockResolvedValue(false);
    const res = await app.inject({ method: "DELETE", url: "/api/autonomy/contacts/g-x" });
    expect(res.statusCode).toBe(404);
    // The app reads only this code as "already removed", never a bare 404.
    expect(res.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});
