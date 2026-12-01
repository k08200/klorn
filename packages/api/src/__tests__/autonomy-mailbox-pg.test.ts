import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Consent is per mailbox, against a real Postgres (epic #1844). One Gmail
// account can be connected twice, as the primary account and as a linked
// inbox, and each connection can hold its own active grant: the partial unique
// index is per connection. The unit tests fake Prisma with one row, so they
// cannot show which grant a lookup picks or which rows a revoke touches.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { grantContact, PRIMARY_INBOX, revokeGrant } from "../agentcore/autonomy-grants.js";
import { revokeGrantsBeforeUnlink } from "../agentcore/autonomy-unlink.js";
import { consentFor } from "../agentcore/unattended-consent.js";
import { prisma } from "../db.js";

const describePg = url ? describe : describe.skip;
const JANE = "jane@example.com";

describePg("one mailbox connected twice (real Postgres)", () => {
  const userIds: string[] = [];
  let userId = "";
  let own = "";
  /** A linked inbox that is the same mailbox as the primary account. */
  let twin = "";
  /** A linked inbox that is another mailbox. */
  let other = "";

  async function connectedUser(address: string) {
    const user = await prisma.user.create({ data: { email: `${randomUUID()}@login.test` } });
    userIds.push(user.id);
    await prisma.userToken.create({
      data: {
        userId: user.id,
        provider: "google",
        accessToken: "enc",
        refreshToken: "enc",
        googleEmail: address,
      },
    });
    return user.id;
  }
  const link = async (email: string) =>
    (await prisma.linkedInboxAccount.create({ data: { userId, provider: "GOOGLE", email } })).id;
  /** A grant row as another time left it, older ones first. */
  const grant = async (inbox: string, inboxAddress: string, minutesAgo: number, address = JANE) =>
    (
      await prisma.contactAutonomyGrant.create({
        data: {
          userId,
          grantedBy: userId,
          inbox,
          inboxAddress,
          address,
          action: "REPLY",
          grantedVia: "SETTINGS",
          grantedAt: new Date(Date.now() - minutesAgo * 60_000),
        },
      })
    ).id;
  const consentVia = async (linkedInboxAccountId: string | null, recipient = JANE) => {
    const consent = await consentFor(userId, { linkedInboxAccountId, recipient });
    return consent?.kind === "grant" ? consent.grantId : null;
  };
  const activeIds = async (forUser = userId) =>
    (
      await prisma.contactAutonomyGrant.findMany({
        where: { userId: forUser, revokedAt: null },
        select: { id: true },
      })
    ).map((row) => row.id);

  beforeEach(async () => {
    own = `me-${randomUUID()}@mine.test`;
    userId = await connectedUser(own);
    twin = await link(own.toUpperCase());
    other = await link(`work-${randomUUID()}@corp.test`);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("an approval on either connection covers both, and no other mailbox", async () => {
    for (const inbox of [PRIMARY_INBOX, twin]) {
      const id = await grant(inbox, own, 5);
      expect(await consentVia(null)).toBe(id);
      expect(await consentVia(twin)).toBe(id);
      expect(await consentVia(other)).toBeNull();
      await prisma.contactAutonomyGrant.deleteMany({ where: { id } });
    }
  });

  it("every lookup names the same grant, the oldest, so the floor's re-check agrees", async () => {
    await grant(PRIMARY_INBOX, own, 1);
    const oldest = await grant(twin, own, 60);
    expect(await consentVia(null)).toBe(oldest);
    expect(await consentVia(twin)).toBe(oldest);
  });

  it("approving again on the other connection adds no second approval", async () => {
    const input = { userId, grantedBy: userId, address: JANE, via: "SETTINGS" as const };
    const first = await grantContact({ ...input, inbox: twin });
    expect(first.created).toBe(true);
    expect(await grantContact({ ...input, inbox: PRIMARY_INBOX })).toEqual({
      id: first.id,
      created: false,
    });
    expect(await activeIds()).toEqual([first.id]);
  });

  it("removing one approval ends all of them for that person there, and nothing else", async () => {
    const onPrimary = await grant(PRIMARY_INBOX, own, 10);
    await grant(twin, own, 5);
    const bob = await grant(PRIMARY_INBOX, own, 5, "bob@example.com");
    const otherInbox = await prisma.linkedInboxAccount.findUniqueOrThrow({ where: { id: other } });
    const elsewhere = await grant(other, otherInbox.email, 5);
    // Another user with the same address on their inbox, who allowed Jane too.
    const firstUser = userId;
    userId = await connectedUser(own);
    const stranger = userId;
    const strangers = await grant(PRIMARY_INBOX, own, 5);
    userId = firstUser;

    expect(await revokeGrant({ userId, grantId: strangers })).toBe(false);
    expect(await revokeGrant({ userId, grantId: onPrimary })).toBe(true);

    expect(await consentVia(null)).toBeNull();
    expect(await consentVia(twin)).toBeNull();
    expect((await activeIds()).sort()).toEqual([bob, elsewhere].sort());
    expect(await consentVia(null, "bob@example.com")).toBe(bob);
    expect(await consentVia(other)).toBe(elsewhere);
    expect(await activeIds(stranger)).toEqual([strangers]);
    // Already ended: nothing more to remove.
    expect(await revokeGrant({ userId, grantId: onPrimary })).toBe(false);
  });

  it("unlinking one connection ends only its own approvals: the mailbox is still connected", async () => {
    const onPrimary = await grant(PRIMARY_INBOX, own, 10);
    await grant(twin, own, 60);
    await revokeGrantsBeforeUnlink(userId, [twin]);
    await prisma.linkedInboxAccount.delete({ where: { id: twin } });
    expect(await activeIds()).toEqual([onPrimary]);
    expect(await consentVia(null)).toBe(onPrimary);
    // Mail that came through the connection that is gone is never answered.
    expect(await consentVia(twin)).toBeNull();
  });
});
