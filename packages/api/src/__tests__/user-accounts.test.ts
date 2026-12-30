/**
 * The account rows Today reads once and hands on: every reader answers the same
 * from them as from its own reads, asks for none of them again, and reads for
 * itself when they could not be read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  userToken: { findMany: vi.fn() },
  linkedInboxAccount: { findMany: vi.fn() },
  linkedCalendarAccount: { findMany: vi.fn() },
}));
vi.mock("../db.js", () => ({ prisma: db, db: {} }));

const { listAccountHealth } = await import("../mail/account-health.js");
const { readUserAccounts } = await import("../mail/user-accounts.js");
const { loadOwnAddresses } = await import("../pim/coattendance/coattendance-store.js");

const accountReads = [db.user.findUnique, db.userToken.findMany, db.linkedInboxAccount.findMany];
const linkedRow = {
  id: "acc-work",
  email: "work@example.com",
  provider: "GOOGLE",
  label: null,
  needsReconnect: false,
  lastSyncedAt: new Date("2026-12-30T10:00:00Z"),
  syncErrorCode: null,
  syncErrorAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.user.findUnique.mockResolvedValue({ email: "me@example.com", primaryInboxLabel: null });
  db.userToken.findMany.mockResolvedValue([
    {
      provider: "google",
      refreshToken: "secret",
      lastSyncedAt: null,
      googleEmail: "g@example.com",
    },
  ]);
  db.linkedInboxAccount.findMany.mockResolvedValue([linkedRow]);
  db.linkedCalendarAccount.findMany.mockResolvedValue([{ email: "cal@example.com" }]);
});

describe("readUserAccounts", () => {
  it("hands on whether there is a refresh token, never the token", async () => {
    const accounts = await readUserAccounts("u1");
    expect(accounts.tokens[0]).toMatchObject({ provider: "google", hasRefreshToken: true });
    expect(JSON.stringify(accounts)).not.toContain("secret");
  });

  it("answers account health and the own addresses without reading them again", async () => {
    const own = [await listAccountHealth("u1"), await loadOwnAddresses("u1")];
    const shared = readUserAccounts("u1");
    await shared;
    for (const read of accountReads) read.mockClear();
    expect([await listAccountHealth("u1", shared), await loadOwnAddresses("u1", shared)]).toEqual(
      own,
    );
    for (const read of accountReads) expect(read).not.toHaveBeenCalled();
    expect([...(own[1] as Set<string>)].sort()).toEqual([
      "cal@example.com",
      "g@example.com",
      "me@example.com",
      "work@example.com",
    ]);
  });

  it("lets every reader ask for itself when the shared read failed", async () => {
    const failed = Promise.resolve(undefined);
    expect(await listAccountHealth("u1", failed)).toEqual(await listAccountHealth("u1"));
    expect(await loadOwnAddresses("u1", failed)).toEqual(await loadOwnAddresses("u1"));
  });
});
