import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A read that only needs a Google client (the strict busy read for unattended
// booking) must never change the user's connection: no blanked login token, no
// reconnect flag, no reconnect notification, even when a token can't be used.
const m = vi.hoisted(() => ({
  tokenRow: null as Record<string, unknown> | null,
  inboxRow: null as Record<string, unknown> | null,
  userTokenUpdate: vi.fn(async () => ({})),
  linkedUpdateMany: vi.fn(async () => ({ count: 1 })),
  inboxUpdateMany: vi.fn(async () => ({ count: 1 })),
  ensureReconnect: vi.fn(async () => ({ id: "n-1", createdAt: new Date() })),
}));

vi.mock("../db.js", () => ({
  prisma: {
    userToken: { findFirst: vi.fn(async () => m.tokenRow), update: m.userTokenUpdate },
    linkedCalendarAccount: { updateMany: m.linkedUpdateMany },
    linkedInboxAccount: {
      findFirst: vi.fn(async () => m.inboxRow),
      updateMany: m.inboxUpdateMany,
    },
  },
}));
vi.mock("../notify/reconnect-notification.js", () => ({
  ensureGmailReconnectNotification: m.ensureReconnect,
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../crypto-tokens.js", () => ({
  decryptToken: (v: string) => {
    if (v === "BAD") throw new Error("decrypt fail");
    return `plain:${v}`;
  },
  decryptOptional: (v: string | null) => {
    if (v === "BAD") throw new Error("decrypt fail");
    return v ? `plain:${v}` : null;
  },
  encryptToken: (v: string) => `enc:${v}`,
  encryptOptional: (v: string | null) => (v ? `enc:${v}` : null),
}));

import { buildLinkedCalendarClient, getAuthedClient, resolveMailClient } from "../mail/gmail.js";

const linkedRow = (overrides: Record<string, unknown> = {}) => ({
  id: "la-1",
  email: "work@example.com",
  accessToken: "AT",
  refreshToken: "RT",
  expiresAt: null,
  ...overrides,
});

const inboxRow = (overrides: Record<string, unknown> = {}) => ({
  id: "li-1",
  userId: "u-1",
  email: "sales@example.com",
  provider: "GOOGLE",
  accessToken: "AT",
  refreshToken: "RT",
  expiresAt: null,
  ...overrides,
});

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  // invalidateGoogleToken only writes in prod; simulate it so a write would show.
  vi.stubEnv("RENDER", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getAuthedClient with markUnusable: false", () => {
  it("answers null for an undecryptable login token and leaves the token and the user alone", async () => {
    m.tokenRow = {
      id: "tok-1",
      userId: "u-1",
      accessToken: "BAD",
      refreshToken: "RT",
      expiresAt: null,
    };

    const client = await getAuthedClient("u-1", { markUnusable: false });

    expect(client).toBeNull();
    expect(m.userTokenUpdate).not.toHaveBeenCalled();
    expect(m.ensureReconnect).not.toHaveBeenCalled();
  });

  it("still blanks the token by default, as every other caller expects", async () => {
    m.tokenRow = {
      id: "tok-1",
      userId: "u-1",
      accessToken: "BAD",
      refreshToken: "RT",
      expiresAt: null,
    };

    expect(await getAuthedClient("u-1")).toBeNull();
    expect(m.userTokenUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("buildLinkedCalendarClient with markUnusable: false", () => {
  it.each([
    ["an undecryptable token", linkedRow({ accessToken: "BAD" })],
    ["no token at all", linkedRow({ accessToken: null, refreshToken: null })],
  ])("answers null for %s and does not flag the account for reconnect", async (_label, row) => {
    const result = buildLinkedCalendarClient("u-1", row, { markUnusable: false });
    await settle();

    expect(result).toBeNull();
    expect(m.linkedUpdateMany).not.toHaveBeenCalled();
  });

  it("still flags by default", async () => {
    buildLinkedCalendarClient("u-1", linkedRow({ accessToken: "BAD" }));
    await settle();

    expect(m.linkedUpdateMany).toHaveBeenCalledTimes(1);
  });
});

describe("resolveMailClient for a linked inbox with markUnusable: false", () => {
  it.each([
    ["an undecryptable token", inboxRow({ accessToken: "BAD" })],
    ["no token at all", inboxRow({ accessToken: null, refreshToken: null })],
  ])("answers null for %s and does not flag the inbox or notify", async (_label, row) => {
    m.inboxRow = row;

    const client = await resolveMailClient("u-1", "li-1", { markUnusable: false });
    await settle();

    expect(client).toBeNull();
    expect(m.inboxUpdateMany).not.toHaveBeenCalled();
    expect(m.ensureReconnect).not.toHaveBeenCalled();
  });

  it("still flags the linked inbox and notifies by default", async () => {
    m.inboxRow = inboxRow({ accessToken: null, refreshToken: null });

    expect(await resolveMailClient("u-1", "li-1")).toBeNull();
    await settle();

    expect(m.inboxUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.ensureReconnect).toHaveBeenCalledTimes(1);
  });
});
