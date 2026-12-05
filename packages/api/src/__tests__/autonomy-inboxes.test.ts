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

import { listReplyInboxes, mailboxFor } from "../agentcore/autonomy-inboxes.js";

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
      { inbox: "primary", address: "me@mine.test", status: "ready", connections: ["primary"] },
      { inbox: "lia-1", address: "work@corp.test", status: "ready", connections: ["lia-1"] },
      { inbox: "lia-2", address: "old@corp.test", status: "reconnect", connections: ["lia-2"] },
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
      { inbox: "primary", address: null, status: "reconnect", connections: ["primary"] },
    ]);
    userToken.findUnique.mockResolvedValue({ googleEmail: null, refreshToken: "enc" });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: null, status: "pending", connections: ["primary"] },
    ]);
  });

  it("needs reconnecting once the primary refresh token is gone, address kept or not", async () => {
    // gmail.ts invalidateGoogleToken clears the tokens and keeps googleEmail.
    userToken.findUnique.mockResolvedValue({ googleEmail: "me@mine.test", refreshToken: null });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: "me@mine.test", status: "reconnect", connections: ["primary"] },
    ]);
    userToken.findUnique.mockResolvedValue({ googleEmail: null, refreshToken: null });
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      { inbox: "primary", address: null, status: "reconnect", connections: ["primary"] },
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
      connections: ["lia-1"],
    });
  });

  it("has no primary inbox for a user without a Google account", async () => {
    userToken.findUnique.mockResolvedValue(null);
    await expect(listReplyInboxes("u1")).resolves.toEqual([]);
  });
});

describe("one mailbox connected twice", () => {
  const twice = (over = {}) => [
    { id: "lia-1", email: "ME@Mine.test", needsReconnect: false, ...over },
    { id: "lia-2", email: "work@corp.test", needsReconnect: false },
  ];

  it("is listed once, with every connection it arrives through", async () => {
    linkedInboxAccount.findMany.mockResolvedValue(twice());
    await expect(listReplyInboxes("u1")).resolves.toEqual([
      {
        inbox: "primary",
        address: "me@mine.test",
        status: "ready",
        connections: ["primary", "lia-1"],
      },
      { inbox: "lia-2", address: "work@corp.test", status: "ready", connections: ["lia-2"] },
    ]);
  });

  it("is usable through any connection that works, and named by one that does", async () => {
    userToken.findUnique.mockResolvedValue({ googleEmail: "me@mine.test", refreshToken: null });
    linkedInboxAccount.findMany.mockResolvedValue(twice());
    expect((await listReplyInboxes("u1"))[0]).toEqual({
      inbox: "lia-1",
      address: "me@mine.test",
      status: "ready",
      connections: ["primary", "lia-1"],
    });
  });

  it("never merges connections whose address is unknown", async () => {
    userToken.findUnique.mockResolvedValue({ googleEmail: null, refreshToken: "enc" });
    linkedInboxAccount.findMany.mockResolvedValue(twice({ email: " " }));
    expect((await listReplyInboxes("u1")).map((i) => i.connections)).toEqual([
      ["primary"],
      ["lia-1"],
      ["lia-2"],
    ]);
  });
});

describe("mailboxFor", () => {
  it("is the mailbox a connection belongs to, only while that connection works", async () => {
    linkedInboxAccount.findMany.mockResolvedValue([
      { id: "lia-1", email: "me@mine.test", needsReconnect: true },
    ]);
    // The primary works; a mail sent back through lia-1 could not be.
    await expect(mailboxFor("u1", null)).resolves.toEqual({
      address: "me@mine.test",
      connections: ["primary", "lia-1"],
    });
    await expect(mailboxFor("u1", "lia-1")).resolves.toBeNull();
    await expect(mailboxFor("u1", "someone-elses")).resolves.toBeNull();
  });
});
