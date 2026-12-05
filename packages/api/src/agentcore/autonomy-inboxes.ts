/**
 * The inboxes a per-contact approval can be given on, and whether each can be
 * used right now (epic #1844). The ONE place that decides it: the approvals
 * screen shows this list, and mailboxFor() below, which every approval,
 * consent check and floor re-check goes through, reads the same connections. So what the screen calls "in effect" is what consentFor() honours
 * (autonomy-in-effect-agrees.test.ts).
 *
 * Only mailboxes Klorn sends unattended replies from are listed: the primary
 * Google account and linked GOOGLE ones (auto-mode-candidates.ts
 * canAutoSendFromMailbox, mail/auto-reply-scope.ts).
 *
 * An inbox is a MAILBOX, not a connection. The same Gmail account can be
 * connected twice (the primary account is also a linked inbox: the link flow
 * refuses the login address, but reconnecting the primary as an account that
 * is already linked does not), and either connection may be the one that
 * stores a given mail. Consent tied to one connection would work or not by
 * chance. So connections with the same own address are one inbox. Consent
 * stays per inbox (founder decision 1): another address never counts.
 * Read-only.
 */

import { prisma } from "../db.js";

/** The inbox key for mail that arrived on the primary account. */
export const PRIMARY_INBOX = "primary";

/**
 * The only linked-inbox provider Klorn sends unattended replies from. Consent
 * exists only there: an approval on another provider's inbox would do nothing
 * now and come alive by itself if sending from it were switched on later.
 * Changing this means deciding that for the approvals, too.
 */
const REPLY_INBOX_PROVIDER = "GOOGLE" as const;

/**
 * ready: an approval can be given and takes effect. pending: the primary
 * account's own address has not been read yet (the backfill fills it in).
 * reconnect: Google refuses the connection, so nothing can be sent.
 */
export type ReplyInboxStatus = "ready" | "pending" | "reconnect";

interface Connection {
  /** "primary" or a LinkedInboxAccount id. */
  inbox: string;
  /** The user's own address there, lowercased; null while it is unknown. */
  address: string | null;
  /** "ready" only with a known address. */
  status: ReplyInboxStatus;
}

/** One mailbox. `inbox` names it by a connection that works, if there is one. */
export interface ReplyInbox extends Connection {
  /** Every connection to this mailbox, `inbox` included. */
  connections: string[];
}

const ownAddress = (raw: string | null): string | null => raw?.trim().toLowerCase() || null;

/**
 * Without a refresh token the connection is dead, though its address may stay
 * (gmail.ts invalidateGoogleToken; getGoogleConnectionStatus says the same). An
 * empty googleEmail is a grant Google already refuses; null is "not read yet".
 */
function primaryInbox(token: {
  googleEmail: string | null;
  refreshToken: string | null;
}): Connection {
  const address = ownAddress(token.googleEmail);
  const connected = Boolean(token.refreshToken) && token.googleEmail !== "";
  if (!connected) return { inbox: PRIMARY_INBOX, address, status: "reconnect" };
  return { inbox: PRIMARY_INBOX, address, status: address ? "ready" : "pending" };
}

/** The user's connections: primary first, then linked ones, oldest first. */
async function listConnections(userId: string): Promise<Connection[]> {
  const [token, linked] = await Promise.all([
    prisma.userToken.findUnique({
      where: { userId_provider: { userId, provider: "google" } },
      select: { googleEmail: true, refreshToken: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId, provider: REPLY_INBOX_PROVIDER },
      select: { id: true, email: true, needsReconnect: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return [
    ...(token ? [primaryInbox(token)] : []),
    ...linked.map((account): Connection => {
      const address = ownAddress(account.email);
      const usable = address !== null && !account.needsReconnect;
      return { inbox: account.id, address, status: usable ? "ready" : "reconnect" };
    }),
  ];
}

/** Connections to the same mailbox: the same known address. An unknown one is alone. */
function sameMailbox(connections: readonly Connection[], one: Connection): Connection[] {
  return one.address === null
    ? [one]
    : connections.filter((other) => other.address === one.address);
}

/** The user's reply inboxes, one per mailbox: primary first, then oldest first. */
export async function listReplyInboxes(userId: string): Promise<ReplyInbox[]> {
  const connections = await listConnections(userId);
  return connections
    .filter((one) => sameMailbox(connections, one)[0] === one)
    .map((first) => {
      const same = sameMailbox(connections, first);
      const named = same.find((connection) => connection.status === "ready") ?? first;
      return { ...named, connections: same.map((connection) => connection.inbox) };
    });
}

export interface Mailbox {
  /** The user's own address there, lowercased. */
  address: string;
  /** Every connection to it: a grant given on any of them is for this mailbox. */
  connections: string[];
}

/**
 * The mailbox behind one connection (EmailMessage.linkedInboxAccountId, null =
 * primary), or null when that connection cannot be used right now: unknown,
 * not the user's, needs reconnecting, its address not read yet, or a provider
 * Klorn never replies from. A reply leaves through this very connection, so
 * another working one does not stand in for it. Read-only.
 */
export async function mailboxFor(
  userId: string,
  linkedInboxAccountId: string | null | undefined,
): Promise<Mailbox | null> {
  const key = linkedInboxAccountId ?? PRIMARY_INBOX;
  const connections = await listConnections(userId);
  const used = connections.find((connection) => connection.inbox === key);
  if (used?.status !== "ready" || used.address === null) return null;
  return {
    address: used.address,
    connections: sameMailbox(connections, used).map((connection) => connection.inbox),
  };
}

/**
 * The user's own address on an inbox, lowercased, or null when it cannot be
 * used right now (mailboxFor). A grant is pinned to this address, and consent
 * counts only while the inbox still has it. Read-only.
 */
export async function currentInboxAddress(
  userId: string,
  linkedInboxAccountId: string | null | undefined,
): Promise<string | null> {
  return (await mailboxFor(userId, linkedInboxAccountId))?.address ?? null;
}
