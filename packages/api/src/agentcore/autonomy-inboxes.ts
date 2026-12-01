/**
 * The inboxes a per-contact approval can be given on, and whether each can be
 * used right now (epic #1844). The ONE place that decides it: the approvals
 * screen shows this list, and currentInboxAddress() below, which every
 * approval, consent check and floor re-check goes through, reads the same
 * list. So what the screen calls "in effect" is what consentFor() honours
 * (autonomy-in-effect-agrees.test.ts).
 *
 * Only mailboxes Klorn sends unattended replies from are listed: the primary
 * Google account and linked GOOGLE ones (auto-mode-candidates.ts
 * canAutoSendFromMailbox, mail/auto-reply-scope.ts). Read-only.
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

export interface ReplyInbox {
  /** "primary" or a LinkedInboxAccount id. */
  inbox: string;
  /** The user's own address there, lowercased; null while it is unknown. */
  address: string | null;
  /** "ready" only with a known address. */
  status: ReplyInboxStatus;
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
}): ReplyInbox {
  const address = ownAddress(token.googleEmail);
  const connected = Boolean(token.refreshToken) && token.googleEmail !== "";
  if (!connected) return { inbox: PRIMARY_INBOX, address, status: "reconnect" };
  return { inbox: PRIMARY_INBOX, address, status: address ? "ready" : "pending" };
}

/** The user's reply inboxes: primary first, then linked ones, oldest first. */
export async function listReplyInboxes(userId: string): Promise<ReplyInbox[]> {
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
    ...linked.map((account): ReplyInbox => {
      const address = ownAddress(account.email);
      const usable = address !== null && !account.needsReconnect;
      return { inbox: account.id, address, status: usable ? "ready" : "reconnect" };
    }),
  ];
}

/**
 * The user's own address on an inbox, lowercased, or null when the inbox
 * cannot be used right now (unknown, not the user's, needs reconnecting, its
 * address not read yet, or a provider Klorn never replies from). A grant is
 * pinned to this address, and consent counts only while the inbox still has
 * it. Read-only.
 */
export async function currentInboxAddress(
  userId: string,
  linkedInboxAccountId: string | null | undefined,
): Promise<string | null> {
  const key = linkedInboxAccountId ?? PRIMARY_INBOX;
  const inbox = (await listReplyInboxes(userId)).find((candidate) => candidate.inbox === key);
  return inbox?.status === "ready" ? inbox.address : null;
}
