/**
 * ContactAutonomyGrant store: the user's explicit, per-contact, per-inbox
 * consent for Klorn to act unattended toward one person (epic #1844,
 * "per-contact consent"). Today the only action is REPLY.
 *
 * The write functions (grantContact, revokeGrant, revokeInboxGrants) are
 * reachable ONLY from session-authenticated user routes and the inbox-unlink
 * path; autonomy-grant-write-guard.test.ts fails on any other importer. No
 * model output, agent tool, rule, sync or learning path may create or change
 * a grant: that is the whole point of consent.
 *
 * Append-only: a (re)grant inserts a row, a revoke only sets revokedAt, so the
 * id stamped on an unattended reply names the exact consent it relied on. The
 * partial unique index "ContactAutonomyGrant_one_active" keeps at most one
 * active row per (userId, inbox, address, action).
 */

import type {
  AutonomyAction,
  AutonomyGrantVia,
  ContactAutonomyGrant,
  Prisma,
} from "@prisma/client";
import { prisma } from "../db.js";
import { isPlainAddress, parseAddress } from "../mail/email-address.js";

/** The inbox key for mail that arrived on the primary account. */
export const PRIMARY_INBOX = "primary";

/**
 * The only linked-inbox provider Klorn sends unattended replies from. Consent
 * exists only there: an approval on another provider's inbox would do nothing
 * now and come alive by itself if sending from it were switched on later.
 * Changing this means deciding that for the approvals, too.
 */
export const REPLY_INBOX_PROVIDER = "GOOGLE" as const;

const ASCII_ONLY = /^[\x21-\x7e]+$/;

/** Thrown when the inbox's own address is unknown, so a grant has nothing to be pinned to. */
export class InboxAddressUnknownError extends Error {
  constructor() {
    super("the inbox's own address is unknown");
    this.name = "InboxAddressUnknownError";
  }
}

/**
 * The user's own address on an inbox, lowercased: the primary Google account
 * (UserToken.googleEmail) or the linked account (LinkedInboxAccount.email,
 * scoped to the user, REPLY_INBOX_PROVIDER only). null when it is unknown,
 * empty (an empty googleEmail is a grant Google already refuses), or an inbox
 * Klorn never sends unattended replies from. A grant is pinned to this address, and
 * consent counts only while the inbox still has it. Read-only.
 */
export async function currentInboxAddress(
  userId: string,
  linkedInboxAccountId: string | null | undefined,
): Promise<string | null> {
  const raw = linkedInboxAccountId
    ? (
        await prisma.linkedInboxAccount.findFirst({
          where: { id: linkedInboxAccountId, userId, provider: REPLY_INBOX_PROVIDER },
          select: { email: true },
        })
      )?.email
    : (
        await prisma.userToken.findUnique({
          where: { userId_provider: { userId, provider: "google" } },
          select: { googleEmail: true },
        })
      )?.googleEmail;
  const address = (raw ?? "").trim().toLowerCase();
  return address ? address : null;
}

/** Thrown when a grant is asked for something that is not one plain ASCII mailbox. */
export class InvalidGrantAddressError extends Error {
  constructor() {
    super("not a single plain ASCII email address");
    this.name = "InvalidGrantAddressError";
  }
}

/**
 * The canonical grant key: exactly one plain mailbox, ASCII only, checked
 * BEFORE lowercasing (U+212A KELVIN SIGN lower-cases to "k" and would fold onto
 * a real contact), then lowercased. No Gmail dot or plus folding: consent is
 * for the exact mailbox the reply goes to. null for anything else.
 */
export function normalizeGrantAddress(raw: string): string | null {
  const written = parseAddress(raw).trim();
  if (!written || !ASCII_ONLY.test(written) || !isPlainAddress(written)) return null;
  return written.toLowerCase();
}

/** EmailMessage.linkedInboxAccountId → the grant's inbox key. */
export function inboxKey(linkedInboxAccountId: string | null | undefined): string {
  return linkedInboxAccountId ?? PRIMARY_INBOX;
}

/** The one definition of "active": not revoked and not expired. */
export function activeGrantWhere(now: Date) {
  return {
    revokedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  } satisfies Prisma.ContactAutonomyGrantWhereInput;
}

export interface GrantKey {
  userId: string;
  inbox: string;
  /** currentInboxAddress() of that inbox. */
  inboxAddress: string;
  /** Already normalized (normalizeGrantAddress). */
  address: string;
  action?: AutonomyAction;
}

/** The active grant for exactly this key, or null. Read-only. */
export async function findActiveGrant(
  key: GrantKey,
  now: Date = new Date(),
): Promise<{ id: string } | null> {
  return prisma.contactAutonomyGrant.findFirst({
    where: {
      userId: key.userId,
      inbox: key.inbox,
      inboxAddress: key.inboxAddress,
      address: key.address,
      action: key.action ?? "REPLY",
      ...activeGrantWhere(now),
    },
    select: { id: true },
  });
}

/** Every grant row of the user (active and revoked), newest first. Read-only. */
export async function listGrants(userId: string): Promise<ContactAutonomyGrant[]> {
  return prisma.contactAutonomyGrant.findMany({
    where: { userId },
    orderBy: { grantedAt: "desc" },
  });
}

/** Does the user have any active REPLY grant? Cheap; read-only. */
export async function hasActiveReplyGrant(
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const row = await prisma.contactAutonomyGrant.findFirst({
    where: { userId, action: "REPLY", ...activeGrantWhere(now) },
    select: { id: true },
  });
  return row !== null;
}

/** The user's active REPLY grants. Read-only. */
export async function listActiveReplyGrants(
  userId: string,
  now: Date = new Date(),
): Promise<ContactAutonomyGrant[]> {
  return prisma.contactAutonomyGrant.findMany({
    where: { userId, action: "REPLY", ...activeGrantWhere(now) },
    orderBy: { grantedAt: "desc" },
  });
}

export interface GrantInput {
  userId: string;
  /** The acting user (the user themself today). */
  grantedBy: string;
  /** inboxKey() of the inbox the consent is for. */
  inbox: string;
  /** Raw address as the user gave it; normalized here. */
  address: string;
  via: AutonomyGrantVia;
  action?: AutonomyAction;
}

function isUniqueConflict(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/**
 * Approve one contact. Inserts a new row, or returns the active one if it
 * already exists (also when a concurrent request won the insert).
 * WRITE PATH: user routes only (see the module comment).
 */
export async function grantContact(input: GrantInput): Promise<{ id: string; created: boolean }> {
  const address = normalizeGrantAddress(input.address);
  if (!address) throw new InvalidGrantAddressError();
  const inboxAddress = await currentInboxAddress(
    input.userId,
    input.inbox === PRIMARY_INBOX ? null : input.inbox,
  );
  if (!inboxAddress) throw new InboxAddressUnknownError();
  const key = {
    userId: input.userId,
    inbox: input.inbox,
    inboxAddress,
    address,
    action: input.action,
  };
  // An expired row is no longer active but is still unrevoked, so the partial
  // unique index would refuse the new one: close it first (EXPIRED).
  const now = new Date();
  await prisma.contactAutonomyGrant.updateMany({
    where: {
      userId: key.userId,
      inbox: key.inbox,
      inboxAddress: key.inboxAddress,
      address: key.address,
      action: key.action ?? "REPLY",
      revokedAt: null,
      expiresAt: { lte: now },
    },
    data: { revokedAt: now, revokedReason: "EXPIRED" },
  });
  const existing = await findActiveGrant(key, now);
  if (existing) return { id: existing.id, created: false };
  try {
    const row = await prisma.contactAutonomyGrant.create({
      data: {
        userId: input.userId,
        grantedBy: input.grantedBy,
        inbox: input.inbox,
        inboxAddress,
        address,
        action: input.action ?? "REPLY",
        grantedVia: input.via,
      },
      select: { id: true },
    });
    return { id: row.id, created: true };
  } catch (err) {
    if (!isUniqueConflict(err)) throw err;
    const winner = await findActiveGrant(key);
    if (!winner) throw err;
    return { id: winner.id, created: false };
  }
}

/**
 * Revoke one of the user's active grants. false when nothing active matched
 * (already revoked, or not this user's). WRITE PATH: user routes only.
 */
export async function revokeGrant(
  input: { userId: string; grantId: string },
  now: Date = new Date(),
): Promise<boolean> {
  const { count } = await prisma.contactAutonomyGrant.updateMany({
    where: { id: input.grantId, userId: input.userId, revokedAt: null },
    data: { revokedAt: now, revokedReason: "USER" },
  });
  return count > 0;
}

/**
 * Revoke every active grant on an inbox the user unlinked ("primary" is not a
 * foreign key, so no cascade can do this). Returns how many were revoked.
 * WRITE PATH: the inbox-unlink path only.
 */
export async function revokeInboxGrants(
  userId: string,
  inbox: string | readonly string[],
  now: Date = new Date(),
): Promise<number> {
  const inboxes = typeof inbox === "string" ? [inbox] : [...inbox];
  if (inboxes.length === 0) return 0;
  const { count } = await prisma.contactAutonomyGrant.updateMany({
    where: {
      userId,
      inbox: inboxes.length === 1 ? inboxes[0] : { in: inboxes },
      revokedAt: null,
    },
    data: { revokedAt: now, revokedReason: "INBOX_UNLINKED" },
  });
  return count;
}
