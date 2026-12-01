/**
 * What the approvals screen calls "in effect" is exactly what consentFor()
 * honours (epic #1844, PR2), in every state an inbox can be in. The route,
 * the store, the inbox list and the consent check are all the real code; only
 * Prisma is faked. If the two ever disagree, the screen either hides a live
 * permission to send in the user's name or promises one that does nothing.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  token: null as { googleEmail: string | null; refreshToken: string | null } | null,
  linked: [] as { id: string; email: string; provider: string; needsReconnect: boolean }[],
  grant: { inbox: "", inboxAddress: "" },
}));
const GRANT = { id: "g-1", userId: "u1", address: "jane@example.com", action: "REPLY" };
const row = () => ({
  ...GRANT,
  ...db.grant,
  grantedAt: new Date("2026-11-29T00:00:00Z"),
  grantedVia: "SETTINGS",
  expiresAt: null,
  revokedAt: null,
});
vi.mock("../db.js", () => ({
  prisma: {
    userToken: { findUnique: async () => db.token },
    linkedInboxAccount: {
      findMany: async ({ where }: { where: { provider: string } }) =>
        db.linked.filter((account) => account.provider === where.provider),
    },
    contactAutonomyGrant: {
      findMany: async () => [row()],
      // Matches on every key consentFor passes, as the database would.
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const stored = row() as Record<string, unknown>;
        const keys = ["userId", "inbox", "inboxAddress", "address", "action"];
        const matches = (key: string) => {
          const wanted = where[key];
          const inList = (wanted as { in?: unknown[] } | undefined)?.in;
          return inList ? inList.includes(stored[key]) : wanted === stored[key];
        };
        return keys.every(matches) ? stored : null;
      },
    },
  },
  db: {},
}));
vi.mock("../auth.js", () => ({ requireAuth: async () => {}, getUserId: () => "u1" }));
vi.mock("../agentcore/autonomy-suggestions.js", () => ({ loadSuggestions: async () => [] }));
vi.mock("../agentcore/auto-send-status.js", () => ({ autoSendStatus: async () => "on" }));
vi.mock("../notify/autonomy-notices.js", () => ({ noteGrantCreated: vi.fn() }));

import { consentFor } from "../agentcore/unattended-consent.js";
import { autonomyGrantRoutes } from "../routes/autonomy-grants.js";

let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  app = Fastify();
  await app.register(autonomyGrantRoutes, { prefix: "/api/autonomy" });
});
afterEach(async () => {
  await app.close();
});

const ME = "me@mine.test";
const WORK = "work@corp.test";
const live = { googleEmail: "Me@Mine.test", refreshToken: "enc" };
const linked = (over = {}) => [
  { id: "lia-1", email: "Work@Corp.test", provider: "GOOGLE", needsReconnect: false, ...over },
];
const onPrimary = { inbox: "primary", inboxAddress: ME };
const onLinked = { inbox: "lia-1", inboxAddress: WORK };

describe("inEffect agrees with consentFor", () => {
  for (const [name, token, accounts, grant, expected] of [
    ["primary, connected", live, [], onPrimary, true],
    ["primary, refresh token gone", { ...live, refreshToken: null }, [], onPrimary, false],
    ["primary, another account now", { ...live, googleEmail: "new@x.test" }, [], onPrimary, false],
    ["primary, address not read yet", { ...live, googleEmail: null }, [], onPrimary, false],
    ["primary, refused by Google", { ...live, googleEmail: "" }, [], onPrimary, false],
    ["primary, disconnected", null, [], onPrimary, false],
    ["linked Google, connected", live, linked(), onLinked, true],
    ["linked Google, needs reconnecting", live, linked({ needsReconnect: true }), onLinked, false],
    ["linked Google, another address", live, linked({ email: "x@corp.test" }), onLinked, false],
    ["linked Naver", live, linked({ provider: "NAVER" }), onLinked, false],
    ["linked Outlook", live, linked({ provider: "OUTLOOK" }), onLinked, false],
    ["linked, unlinked since", live, [], onLinked, false],
  ] as const) {
    it(`${name}: ${expected}`, async () => {
      db.token = token;
      db.linked = [...accounts];
      db.grant = grant;
      const res = await app.inject({ method: "GET", url: "/api/autonomy/contacts" });
      const consent = await consentFor("u1", {
        linkedInboxAccountId: grant.inbox === "primary" ? null : grant.inbox,
        recipient: "Jane <jane@example.com>",
      });
      expect(consent !== null, "consentFor").toBe(expected);
      expect(res.json().grants[0].inEffect, "the screen").toBe(expected);
    });
  }
});

describe("one mailbox connected twice (the primary account is also a linked inbox)", () => {
  // Either connection can ingest a mail, so consent belongs to the mailbox.
  const same = (over = {}) => linked({ email: "ME@mine.test", ...over });
  for (const [name, accounts, grant, mailOn, expected] of [
    ["allowed on the primary, mail via the linked one", same(), onPrimary, "lia-1", true],
    [
      "allowed on the linked one, mail via the primary",
      same(),
      { inbox: "lia-1", inboxAddress: ME },
      null,
      true,
    ],
    [
      "allowed on the linked one, which now needs reconnecting, mail via the primary",
      same({ needsReconnect: true }),
      { inbox: "lia-1", inboxAddress: ME },
      null,
      true,
    ],
    ["allowed on the primary, mail via another mailbox", linked(), onPrimary, "lia-1", false],
    ["allowed on another mailbox, mail via the primary", linked(), onLinked, null, false],
    [
      "allowed on a connection that is gone, same address",
      [],
      { inbox: "lia-gone", inboxAddress: ME },
      null,
      false,
    ],
    [
      "allowed on a Naver connection with the same address",
      same({ provider: "NAVER" }),
      { inbox: "lia-1", inboxAddress: ME },
      null,
      false,
    ],
    [
      "allowed while that connection was another account",
      same(),
      { inbox: "lia-1", inboxAddress: "old@x.test" },
      null,
      false,
    ],
  ] as const) {
    it(`${name}: ${expected}`, async () => {
      db.token = live;
      db.linked = [...accounts];
      db.grant = grant;
      const consent = await consentFor("u1", {
        linkedInboxAccountId: mailOn,
        recipient: "Jane <jane@example.com>",
      });
      expect(consent !== null).toBe(expected);
    });
  }

  it("the screen agrees: one inbox, and an approval on either connection is in effect", async () => {
    db.token = live;
    db.linked = [...same(), { ...same()[0], id: "lia-2", email: WORK }] as typeof db.linked;
    for (const grant of [onPrimary, { inbox: "lia-1", inboxAddress: ME }]) {
      db.grant = grant;
      const body = (await app.inject({ method: "GET", url: "/api/autonomy/contacts" })).json();
      expect(body.inboxes).toEqual([
        { inbox: "primary", address: ME, status: "ready" },
        { inbox: "lia-2", address: WORK, status: "ready" },
      ]);
      expect(body.grants[0]).toMatchObject({ inEffect: true, inbox: "primary" });
    }
  });

  it("an approval is named by the inbox the screen lists, unless its connection is gone", async () => {
    // The screen explains an approval by its inbox id. A gone connection must
    // read as gone ("allow this person again"), never as one that will be back.
    db.token = live;
    db.linked = [...same()];
    db.grant = { inbox: "lia-gone", inboxAddress: ME };
    const body = (await app.inject({ method: "GET", url: "/api/autonomy/contacts" })).json();
    expect(body.grants[0]).toMatchObject({ inEffect: false, inbox: "lia-gone" });
  });
});
