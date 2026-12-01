/**
 * The inboxes a per-contact approval can be given on (epic #1844): the
 * mailboxes Klorn can send an unattended reply from. Today that is the primary
 * Google account and linked GOOGLE ones (auto-mode-candidates.ts
 * canAutoSendFromMailbox, mail/auto-reply-scope.ts). Approvals for any other
 * inbox are neither offered nor accepted (autonomy-grants.ts
 * currentInboxAddress): they could do nothing today, and must not come alive
 * by themselves if sending from that provider is switched on later. Read-only.
 */

import { prisma } from "../db.js";
import { PRIMARY_INBOX, REPLY_INBOX_PROVIDER } from "./autonomy-grants.js";

/**
 * ready: an approval can be given and takes effect. pending: the primary
 * account's own address has not been read yet (the backfill fills it in).
 * reconnect: Google refuses the connection, so nothing can be sent.
 */
export type ReplyInboxStatus = "ready" | "pending" | "reconnect";

export interface ReplyInbox {
  /** inboxKey(): "primary" or a LinkedInboxAccount id. */
  inbox: string;
  /** The user's own address there, lowercased; null while it is unknown. */
  address: string | null;
  status: ReplyInboxStatus;
}

/** An empty googleEmail is a grant Google already refuses; null is "not read yet". */
function primaryInbox(googleEmail: string | null): ReplyInbox {
  const address = googleEmail?.trim().toLowerCase() || null;
  if (address) return { inbox: PRIMARY_INBOX, address, status: "ready" };
  return {
    inbox: PRIMARY_INBOX,
    address: null,
    status: googleEmail === null ? "pending" : "reconnect",
  };
}

/** The user's reply inboxes: primary first, then linked ones, oldest first. */
export async function listReplyInboxes(userId: string): Promise<ReplyInbox[]> {
  const [token, linked] = await Promise.all([
    prisma.userToken.findUnique({
      where: { userId_provider: { userId, provider: "google" } },
      select: { googleEmail: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId, provider: REPLY_INBOX_PROVIDER },
      select: { id: true, email: true, needsReconnect: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return [
    ...(token ? [primaryInbox(token.googleEmail)] : []),
    ...linked.map(
      (account): ReplyInbox => ({
        inbox: account.id,
        address: account.email.trim().toLowerCase(),
        status: account.needsReconnect ? "reconnect" : "ready",
      }),
    ),
  ];
}
