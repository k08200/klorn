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
import { loadNeverAnswered } from "./autonomy-answerable.js";
import { currentInboxAddress, mailboxFor, PRIMARY_INBOX } from "./autonomy-inboxes.js";

export { currentInboxAddress, PRIMARY_INBOX };

const ASCII_ONLY = /^[\x21-\x7e]+$/;

/** Thrown when the inbox cannot be used, so a grant has no address to be pinned to. */
export class InboxAddressUnknownError extends Error {
  constructor() {
    super("the inbox's own address is unknown");
    this.name = "InboxAddressUnknownError";
  }
}

/** Thrown for an address the unattended guards always refuse (autonomy-answerable.ts). */
export class NeverAnsweredAddressError extends Error {
  constructor() {
    super("Klorn never replies to this address unattended");
    this.name = "NeverAnsweredAddressError";
  }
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
  /** Every connection to the mailbox (mailboxFor): a grant on any of them counts. */
  connections: string[];
  /** The mailbox's own address: a grant pinned to another one never counts. */
  inboxAddress: string;
  /** Already normalized (normalizeGrantAddress). */
  address: string;
  action?: AutonomyAction;
}

/**
 * The active grant for exactly this mailbox, address and action, or null. The
 * oldest if there are several (one per connection), so the floor's re-check
 * finds the same one. Read-only.
 */
export async function findActiveGrant(
  key: GrantKey,
  now: Date = new Date(),
): Promise<{ id: string } | null> {
  return prisma.contactAutonomyGrant.findFirst({
    where: {
      userId: key.userId,
      inbox: { in: key.connections },
      inboxAddress: key.inboxAddress,
      address: key.address,
      action: key.action ?? "REPLY",
      ...activeGrantWhere(now),
    },
    orderBy: [{ grantedAt: "asc" }, { id: "asc" }],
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
  if ((await loadNeverAnswered(input.userId))(address)) throw new NeverAnsweredAddressError();
  const mailbox = await mailboxFor(
    input.userId,
    input.inbox === PRIMARY_INBOX ? null : input.inbox,
  );
  if (!mailbox) throw new InboxAddressUnknownError();
  const inboxAddress = mailbox.address;
  const key = {
    userId: input.userId,
    connections: mailbox.connections,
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
      inbox: { in: key.connections },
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
 * Revoke the user's permission that this grant stands for: every active grant
 * for the same person on the same mailbox, whichever connection holds it. One
 * left behind would keep Klorn replying after the user said stop. false when
 * the grant is not active (already revoked, or not this user's). WRITE PATH:
 * user routes only.
 */
export async function revokeGrant(
  input: { userId: string; grantId: string },
  now: Date = new Date(),
): Promise<boolean> {
  const grant = await prisma.contactAutonomyGrant.findFirst({
    where: { id: input.grantId, userId: input.userId, revokedAt: null },
    select: { inboxAddress: true, address: true, action: true },
  });
  if (!grant) return false;
  const { count } = await prisma.contactAutonomyGrant.updateMany({
    where: {
      userId: input.userId,
      inboxAddress: grant.inboxAddress,
      address: grant.address,
      action: grant.action,
      revokedAt: null,
    },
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
