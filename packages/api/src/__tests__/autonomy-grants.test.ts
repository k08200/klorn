/**
 * ContactAutonomyGrant store (agentcore/autonomy-grants.ts) and the one
 * consent predicate both unattended send paths use (agentcore/unattended-consent.ts).
 * Epic #1844, "per-contact consent": the user's explicit, per-contact,
 * per-inbox approval is the ONLY thing that lets Klorn answer someone
 * unattended. Prisma is mocked at the db.js boundary (repo convention).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const grant = vi.hoisted(() => ({
  create: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
}));
const userToken = vi.hoisted(() => ({ findUnique: vi.fn() }));
const linkedInboxAccount = vi.hoisted(() => ({ findMany: vi.fn() }));
const neverAnswered = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-answerable.js", () => ({
  loadNeverAnswered: async () => neverAnswered,
}));
vi.mock("../db.js", () => ({
  prisma: { contactAutonomyGrant: grant, userToken, linkedInboxAccount },
  db: {},
}));

import {
  activeGrantWhere,
  currentInboxAddress,
  findActiveGrant,
  grantContact,
  InboxAddressUnknownError,
  InvalidGrantAddressError,
  inboxKey,
  NeverAnsweredAddressError,
  normalizeGrantAddress,
  revokeGrant,
  revokeInboxGrants,
} from "../agentcore/autonomy-grants.js";
import { consentFor } from "../agentcore/unattended-consent.js";

const NOW = new Date("2026-11-29T12:00:00Z");

beforeEach(() => {
  for (const fn of [
    ...Object.values(grant),
    userToken.findUnique,
    linkedInboxAccount.findMany,
    neverAnswered,
  ]) {
    fn.mockReset();
  }
  // The user's own address on each inbox, the identity a grant is pinned to.
  userToken.findUnique.mockResolvedValue({ googleEmail: "me@mine.test", refreshToken: "enc" });
  neverAnswered.mockReturnValue(false);
  grant.updateMany.mockResolvedValue({ count: 0 });
  linkedInboxAccount.findMany.mockResolvedValue([
    { id: "lia-1", email: "Work@Corp.test", needsReconnect: false },
  ]);
});

describe("currentInboxAddress — the account a grant is pinned to", () => {
  it("is the primary Google account's address for the primary inbox", async () => {
    await expect(currentInboxAddress("u1", null)).resolves.toBe("me@mine.test");
    expect(userToken.findUnique.mock.calls[0]?.[0].where).toEqual({
      userId_provider: { userId: "u1", provider: "google" },
    });
  });

  it("is the linked account's address, lowercased, scoped to the user", async () => {
    await expect(currentInboxAddress("u1", "lia-1")).resolves.toBe("work@corp.test");
    expect(linkedInboxAccount.findMany.mock.calls[0]?.[0].where).toEqual({
      userId: "u1",
      provider: "GOOGLE",
    });
  });

  it("is unknown (null) for an empty or missing address", async () => {
    userToken.findUnique.mockResolvedValue({ googleEmail: "", refreshToken: "enc" });
    await expect(currentInboxAddress("u1", null)).resolves.toBeNull();
    await expect(currentInboxAddress("u1", "lia-gone")).resolves.toBeNull();
  });

  it("is unknown (null) while the inbox needs reconnecting: no consent, no new approval", async () => {
    userToken.findUnique.mockResolvedValue({ googleEmail: "me@mine.test", refreshToken: null });
    await expect(currentInboxAddress("u1", null)).resolves.toBeNull();
    linkedInboxAccount.findMany.mockResolvedValue([
      { id: "lia-1", email: "work@corp.test", needsReconnect: true },
    ]);
    await expect(currentInboxAddress("u1", "lia-1")).resolves.toBeNull();
  });
});

describe("grantContact — people Klorn never answers", () => {
  it("refuses an approval that could never do anything, and writes nothing", async () => {
    neverAnswered.mockReturnValue(true);
    await expect(
      grantContact({
        userId: "u1",
        grantedBy: "u1",
        inbox: "primary",
        address: "No-Reply@Shop.example",
        via: "SETTINGS",
      }),
    ).rejects.toBeInstanceOf(NeverAnsweredAddressError);
    expect(neverAnswered).toHaveBeenCalledWith("no-reply@shop.example");
    expect(grant.create).not.toHaveBeenCalled();
    expect(grant.updateMany).not.toHaveBeenCalled();
  });
});

describe("normalizeGrantAddress — exact mailbox, lowercase, plain ASCII", () => {
  it("parses a display name and lowercases the mailbox", () => {
    expect(normalizeGrantAddress("Jane <Jane@Example.com>")).toBe("jane@example.com");
    expect(normalizeGrantAddress("  jane@example.com ")).toBe("jane@example.com");
  });

  it("refuses anything that is not one plain ASCII mailbox", () => {
    for (const bad of [
      "",
      "jane",
      "@example.com",
      "example.com",
      "a@x.com, b@y.com",
      "Kate@example.com", // KELVIN SIGN lower-cases to "k": never fold onto a real contact
      "jäne@example.com",
    ]) {
      expect(normalizeGrantAddress(bad)).toBeNull();
    }
  });

  it("does not fold Gmail dots or plus tags: consent is for the exact mailbox", () => {
    expect(normalizeGrantAddress("j.ane+x@gmail.com")).toBe("j.ane+x@gmail.com");
  });
});

describe("inboxKey", () => {
  it("names the primary inbox and keeps a linked inbox id", () => {
    expect(inboxKey(null)).toBe("primary");
    expect(inboxKey(undefined)).toBe("primary");
    expect(inboxKey("lia-1")).toBe("lia-1");
  });
});

describe("activeGrantWhere / findActiveGrant", () => {
  it("is active only when not revoked and not expired", () => {
    expect(activeGrantWhere(NOW)).toEqual({
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: NOW } }],
    });
  });

  it("looks up exactly this user, inbox, address and action", async () => {
    grant.findFirst.mockResolvedValue({ id: "g-1" });
    await expect(
      findActiveGrant(
        {
          userId: "u1",
          connections: ["primary", "lia-9"],
          inboxAddress: "me@mine.test",
          address: "jane@example.com",
        },
        NOW,
      ),
    ).resolves.toEqual({ id: "g-1" });
    // The oldest wins, so two lookups never name different grants.
    expect(grant.findFirst.mock.calls[0]?.[0].orderBy).toEqual([
      { grantedAt: "asc" },
      { id: "asc" },
    ]);
    expect(grant.findFirst.mock.calls[0]?.[0].where).toEqual({
      userId: "u1",
      inbox: { in: ["primary", "lia-9"] },
      inboxAddress: "me@mine.test",
      address: "jane@example.com",
      action: "REPLY",
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: NOW } }],
    });
  });
});

describe("grantContact — append-only, idempotent while active", () => {
  it("inserts a new row with who, where and how", async () => {
    grant.findFirst.mockResolvedValue(null);
    grant.create.mockResolvedValue({ id: "g-new", grantedAt: NOW });
    const result = await grantContact({
      userId: "u1",
      grantedBy: "u1",
      inbox: "primary",
      address: "Jane <JANE@example.com>",
      via: "SUGGESTION",
    });
    expect(result).toEqual({ id: "g-new", created: true });
    expect(grant.create.mock.calls[0]?.[0].data).toEqual({
      userId: "u1",
      grantedBy: "u1",
      inbox: "primary",
      inboxAddress: "me@mine.test",
      address: "jane@example.com",
      action: "REPLY",
      grantedVia: "SUGGESTION",
    });
  });

  it("first closes an expired-but-unrevoked grant, so it cannot block a new one", async () => {
    grant.findFirst.mockResolvedValue(null);
    grant.create.mockResolvedValue({ id: "g-new" });
    await grantContact({
      userId: "u1",
      grantedBy: "u1",
      inbox: "primary",
      address: "jane@example.com",
      via: "SETTINGS",
    });
    expect(grant.updateMany.mock.calls[0]?.[0]).toEqual({
      where: {
        userId: "u1",
        inbox: { in: ["primary"] },
        inboxAddress: "me@mine.test",
        address: "jane@example.com",
        action: "REPLY",
        revokedAt: null,
        expiresAt: { lte: expect.any(Date) },
      },
      data: { revokedAt: expect.any(Date), revokedReason: "EXPIRED" },
    });
    expect(grant.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      grant.create.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("returns the active grant instead of a second one", async () => {
    grant.findFirst.mockResolvedValue({ id: "g-active" });
    await expect(
      grantContact({
        userId: "u1",
        grantedBy: "u1",
        inbox: "primary",
        address: "jane@example.com",
        via: "SETTINGS",
      }),
    ).resolves.toEqual({ id: "g-active", created: false });
    expect(grant.create).not.toHaveBeenCalled();
  });

  it("resolves a concurrent insert (partial unique index) to the winner", async () => {
    grant.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "g-winner" });
    grant.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    await expect(
      grantContact({
        userId: "u1",
        grantedBy: "u1",
        inbox: "primary",
        address: "jane@example.com",
        via: "SETTINGS",
      }),
    ).resolves.toEqual({ id: "g-winner", created: false });
  });

  it("refuses when the inbox's own address is unknown (nothing to pin consent to)", async () => {
    userToken.findUnique.mockResolvedValue({ googleEmail: "", refreshToken: "enc" });
    await expect(
      grantContact({
        userId: "u1",
        grantedBy: "u1",
        inbox: "primary",
        address: "jane@example.com",
        via: "SETTINGS",
      }),
    ).rejects.toBeInstanceOf(InboxAddressUnknownError);
    expect(grant.create).not.toHaveBeenCalled();
  });

  it("refuses an address that is not one plain ASCII mailbox", async () => {
    await expect(
      grantContact({
        userId: "u1",
        grantedBy: "u1",
        inbox: "primary",
        address: "@example.com",
        via: "SETTINGS",
      }),
    ).rejects.toBeInstanceOf(InvalidGrantAddressError);
    expect(grant.create).not.toHaveBeenCalled();
  });
});

describe("grantContact — one mailbox connected twice", () => {
  it("returns the approval given on the other connection instead of a second one", async () => {
    linkedInboxAccount.findMany.mockResolvedValue([
      { id: "lia-1", email: "me@mine.test", needsReconnect: false },
    ]);
    grant.findFirst.mockResolvedValue({ id: "g-linked" });
    await expect(
      grantContact({
        userId: "u1",
        grantedBy: "u1",
        inbox: "primary",
        address: "jane@example.com",
        via: "SETTINGS",
      }),
    ).resolves.toEqual({ id: "g-linked", created: false });
    expect(grant.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      inbox: { in: ["primary", "lia-1"] },
      inboxAddress: "me@mine.test",
    });
    expect(grant.create).not.toHaveBeenCalled();
  });
});

describe("revokeGrant / revokeInboxGrants — keep the row, stamp why", () => {
  it("revokes every active approval of that person on that mailbox, whichever connection holds it", async () => {
    grant.findFirst.mockResolvedValue({
      inboxAddress: "me@mine.test",
      address: "jane@example.com",
      action: "REPLY",
    });
    grant.updateMany.mockResolvedValue({ count: 2 });
    await expect(revokeGrant({ userId: "u1", grantId: "g-1" }, NOW)).resolves.toBe(true);
    expect(grant.findFirst.mock.calls[0]?.[0].where).toEqual({
      id: "g-1",
      userId: "u1",
      revokedAt: null,
    });
    // Leaving one behind would keep Klorn replying after the user said stop.
    expect(grant.updateMany.mock.calls[0]?.[0]).toEqual({
      where: {
        userId: "u1",
        inboxAddress: "me@mine.test",
        address: "jane@example.com",
        action: "REPLY",
        revokedAt: null,
      },
      data: { revokedAt: NOW, revokedReason: "USER" },
    });
  });

  it("answers false when nothing active matched (already revoked, or not this user's)", async () => {
    grant.findFirst.mockResolvedValue(null);
    await expect(revokeGrant({ userId: "u1", grantId: "g-x" }, NOW)).resolves.toBe(false);
    expect(grant.updateMany).not.toHaveBeenCalled();
  });

  it("revokes several unlinked inboxes at once, and nothing for none", async () => {
    grant.updateMany.mockResolvedValue({ count: 2 });
    await expect(revokeInboxGrants("u1", ["lia-1", "lia-2"], NOW)).resolves.toBe(2);
    expect(grant.updateMany.mock.calls[0]?.[0].where).toEqual({
      userId: "u1",
      inbox: { in: ["lia-1", "lia-2"] },
      revokedAt: null,
    });
    await expect(revokeInboxGrants("u1", [], NOW)).resolves.toBe(0);
    expect(grant.updateMany).toHaveBeenCalledTimes(1);
  });

  it("revokes every active grant on an inbox the user unlinked", async () => {
    grant.updateMany.mockResolvedValue({ count: 3 });
    await expect(revokeInboxGrants("u1", "lia-1", NOW)).resolves.toBe(3);
    expect(grant.updateMany.mock.calls[0]?.[0]).toEqual({
      where: { userId: "u1", inbox: "lia-1", revokedAt: null },
      data: { revokedAt: NOW, revokedReason: "INBOX_UNLINKED" },
    });
  });
});

describe("consentFor — the one predicate both unattended send paths use", () => {
  const mail = { linkedInboxAccountId: null, recipient: "Jane <jane@example.com>" };

  it("is the active grant for exactly this recipient in this mail's inbox", async () => {
    grant.findFirst.mockResolvedValue({ id: "g-1" });
    await expect(consentFor("u1", mail, NOW)).resolves.toEqual({ kind: "grant", grantId: "g-1" });
    expect(grant.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      userId: "u1",
      inbox: { in: ["primary"] },
      inboxAddress: "me@mine.test",
      address: "jane@example.com",
    });
  });

  it("is no grant consent when the inbox's own address is unknown (a grant cannot outlive its account)", async () => {
    userToken.findUnique.mockResolvedValue(null);
    await expect(consentFor("u1", mail, NOW)).resolves.toBeNull();
    expect(grant.findFirst).not.toHaveBeenCalled();
    // A rule naming the exact address does not depend on the inbox address.
    await expect(
      consentFor("u1", { ...mail, rule: { ruleId: "r-1", namesSenderExactly: true } }, NOW),
    ).resolves.toEqual({ kind: "rule", ruleId: "r-1" });
  });

  it("uses the linked inbox the mail arrived on", async () => {
    grant.findFirst.mockResolvedValue(null);
    await consentFor("u1", { ...mail, linkedInboxAccountId: "lia-1" }, NOW);
    expect(grant.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      inbox: { in: ["lia-1"] },
    });
  });

  it("accepts a rule that names this exact address, with the rule as provenance", async () => {
    grant.findFirst.mockResolvedValue(null);
    await expect(
      consentFor("u1", { ...mail, rule: { ruleId: "r-1", namesSenderExactly: true } }, NOW),
    ).resolves.toEqual({ kind: "rule", ruleId: "r-1" });
  });

  it("does not let a domain or suffix rule stand in for consent", async () => {
    grant.findFirst.mockResolvedValue(null);
    await expect(
      consentFor("u1", { ...mail, rule: { ruleId: "r-1", namesSenderExactly: false } }, NOW),
    ).resolves.toBeNull();
  });

  it("prefers a grant over a rule (the grant id is what gets stamped)", async () => {
    grant.findFirst.mockResolvedValue({ id: "g-1" });
    await expect(
      consentFor("u1", { ...mail, rule: { ruleId: "r-1", namesSenderExactly: true } }, NOW),
    ).resolves.toEqual({ kind: "grant", grantId: "g-1" });
  });

  it("is no consent for a recipient that is not one plain ASCII mailbox", async () => {
    await expect(
      consentFor("u1", { ...mail, recipient: "Kate@example.com" }, NOW),
    ).resolves.toBeNull();
    expect(grant.findFirst).not.toHaveBeenCalled();
  });
});

describe("consentStillHolds — the floor's re-check right before the send", () => {
  const emailMessage = { findFirst: vi.fn() };
  const emailRule = { findFirst: vi.fn() };
  beforeEach(async () => {
    const { prisma } = await import("../db.js");
    Object.assign(prisma as unknown as Record<string, unknown>, { emailMessage, emailRule });
    emailMessage.findFirst.mockReset();
    emailRule.findFirst.mockReset();
    emailMessage.findFirst.mockResolvedValue({ linkedInboxAccountId: null });
  });

  it("holds when the same grant is still active for this recipient on the mail's inbox", async () => {
    const { consentStillHolds } = await import("../agentcore/unattended-consent.js");
    grant.findFirst.mockResolvedValue({ id: "g-1" });
    await expect(
      consentStillHolds(
        "u1",
        { kind: "grant", grantId: "g-1" },
        {
          inReplyToEmailId: "email-1",
          recipient: "jane@example.com",
        },
      ),
    ).resolves.toBe(true);
    expect(emailMessage.findFirst.mock.calls[0]?.[0].where).toEqual({
      userId: "u1",
      OR: [{ id: "email-1" }, { gmailId: "email-1" }],
    });
  });

  it("does not hold once revoked, replaced by another grant, or the mail is gone", async () => {
    const { consentStillHolds } = await import("../agentcore/unattended-consent.js");
    const query = { inReplyToEmailId: "email-1", recipient: "jane@example.com" };
    grant.findFirst.mockResolvedValue(null);
    await expect(consentStillHolds("u1", { kind: "grant", grantId: "g-1" }, query)).resolves.toBe(
      false,
    );
    grant.findFirst.mockResolvedValue({ id: "g-2" });
    await expect(consentStillHolds("u1", { kind: "grant", grantId: "g-1" }, query)).resolves.toBe(
      false,
    );
    emailMessage.findFirst.mockResolvedValue(null);
    await expect(consentStillHolds("u1", { kind: "grant", grantId: "g-2" }, query)).resolves.toBe(
      false,
    );
  });

  it("holds for a rule only while it is active and still names the exact address", async () => {
    const { consentStillHolds } = await import("../agentcore/unattended-consent.js");
    const query = { inReplyToEmailId: "email-1", recipient: "jane@example.com" };
    const rule = { kind: "rule" as const, ruleId: "r-1" };
    emailRule.findFirst.mockResolvedValue({ conditions: { from: ["Jane@Example.com"] } });
    await expect(consentStillHolds("u1", rule, query)).resolves.toBe(true);
    expect(emailRule.findFirst.mock.calls[0]?.[0].where).toEqual({
      id: "r-1",
      userId: "u1",
      isActive: true,
      actionType: "AUTO_REPLY",
    });
    emailRule.findFirst.mockResolvedValue({ conditions: { from: ["@example.com"] } });
    await expect(consentStillHolds("u1", rule, query)).resolves.toBe(false);
    emailRule.findFirst.mockResolvedValue(null);
    await expect(consentStillHolds("u1", rule, query)).resolves.toBe(false);
  });
});
