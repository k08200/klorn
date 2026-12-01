/**
 * The inboxes a per-contact approval can be given on (epic #1844, PR2): only
 * mailboxes Klorn can send an unattended reply from, i.e. the primary Google
 * account and linked GOOGLE ones. A NAVER, iCloud or Outlook inbox is never
 * offered: an approval there could do nothing today, and must not come alive
 * by itself if sending from that provider is switched on later.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const userToken = vi.hoisted(() => ({ findUnique: vi.fn() }));
const linkedInboxAccount = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { userToken, linkedInboxAccount }, db: {} }));

import { listReplyInboxes } from "../agentcore/autonomy-inboxes.js";

beforeEach(() => {
  userToken.findUnique.mockReset();
  linkedInboxAccount.findMany.mockReset();
  userToken.findUnique.mockResolvedValue({ googleEmail: "Me@Mine.test ", refreshToken: "enc" });
  linkedInboxAccount.findMany.mockResolvedValue([]);
});

describe("listReplyInboxes", () => {
  it("lists the primary account, then the user's linked Google inboxes, lowercased", async () => {
    linkedInboxAccount.findMany.mockResolvedValue([
      { id: "lia-1", email: "Work@Corp.test", needsReconnect: false },
      { id: "lia-2", email: "old@corp.test", needsReconnect: true },
    ]);
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: "me@mine.test", status: "ready" },
      { inbox: "lia-1", address: "work@corp.test", status: "ready" },
      { inbox: "lia-2", address: "old@corp.test", status: "reconnect" },
    ]);
  });

  it("asks only for this user's linked GOOGLE inboxes", async () => {
    await listReplyInboxes("u1");
    expect(linkedInboxAccount.findMany.mock.calls[0]?.[0].where).toEqual({
      userId: "u1",
      provider: "GOOGLE",
    });
  });

  it("tells a primary address Google refuses (empty) from one not read yet (null)", async () => {
    userToken.findUnique.mockResolvedValue({ googleEmail: "", refreshToken: "enc" });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: null, status: "reconnect" },
    ]);
    userToken.findUnique.mockResolvedValue({ googleEmail: null, refreshToken: "enc" });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: null, status: "pending" },
    ]);
  });

  it("needs reconnecting once the primary refresh token is gone, address kept or not", async () => {
    // gmail.ts invalidateGoogleToken clears the tokens and keeps googleEmail.
    userToken.findUnique.mockResolvedValue({ googleEmail: "me@mine.test", refreshToken: null });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: "me@mine.test", status: "reconnect" },
    ]);
    userToken.findUnique.mockResolvedValue({ googleEmail: null, refreshToken: null });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: null, status: "reconnect" },
    ]);
  });

  it("never returns an empty address: a linked inbox without one is not usable", async () => {
    linkedInboxAccount.findMany.mockResolvedValue([
      { id: "lia-1", email: " ", needsReconnect: false },
    ]);
    expect((await listReplyInboxes("u1"))[1]).toEqual({
      inbox: "lia-1",
      address: null,
      status: "reconnect",
    });
  });

  it("has no primary inbox for a user without a Google account", async () => {
    userToken.findUnique.mockResolvedValue(null);
    await expect(listReplyInboxes("u1")).resolves.toEqual([]);
  });
});
