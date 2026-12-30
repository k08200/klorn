/**
 * Which addresses a person has PROVEN to own. A photo stands beside mail from
 * these and no others, so an address someone merely typed must never count:
 *
 *   - the sign-in address, once verified;
 *   - the primary Google account, as Gmail itself named it;
 *   - a linked Google account and the account's own Klorn address;
 *   - a mailbox opened with a password at a provider's own server, when the
 *     address is on a domain only that provider hands out.
 *
 * Left out on purpose:
 *   - generic IMAP: the person names the server too, so theirs would accept
 *     any address as a login;
 *   - Outlook: the address is Graph's `mail`, which an administrator of any
 *     Microsoft tenant can set to someone else's address;
 *   - a mailbox that needs reconnecting: it may have been given to someone else.
 */

import type { InboxProvider } from "@prisma/client";
import { prisma } from "../db.js";

/** The domains a password at this provider proves. */
const PASSWORD_DOMAINS: Partial<Record<InboxProvider, readonly string[]>> = {
  NAVER: ["naver.com"],
  ICLOUD: ["icloud.com", "me.com", "mac.com"],
  DAUM: ["daum.net", "hanmail.net"],
  KAKAO: ["kakao.com"],
  YAHOO: ["yahoo.com"],
  AOL: ["aol.com"],
  FASTMAIL: ["fastmail.com", "fastmail.fm"],
  ZOHO: ["zohomail.com", "zoho.com"],
};

export function linkedAddressIsProof(provider: InboxProvider, address: string): boolean {
  if (provider === "GOOGLE" || provider === "KLORN") return true;
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  return PASSWORD_DOMAINS[provider]?.includes(domain) ?? false;
}

const WORKING = { needsReconnect: false, imapAuthFailures: 0 } as const;

/**
 * The people who have proven each of these lowercase addresses. Three queries
 * whatever the number of addresses.
 */
export async function provenOwnersOf(
  addresses: readonly string[],
): Promise<Map<string, Set<string>>> {
  const owners = new Map<string, Set<string>>();
  if (addresses.length === 0) return owners;
  const wanted = [...addresses];
  const [users, primaries, linked] = await Promise.all([
    prisma.user.findMany({
      where: { email: { in: wanted }, emailVerified: true },
      select: { id: true, email: true },
    }),
    prisma.userToken.findMany({
      where: { provider: "google", googleEmail: { in: wanted } },
      select: { userId: true, googleEmail: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { email: { in: wanted }, ...WORKING },
      select: { userId: true, email: true, provider: true },
    }),
  ]);
  const add = (address: string, userId: string) => {
    const held = owners.get(address) ?? new Set<string>();
    held.add(userId);
    owners.set(address, held);
  };
  for (const user of users) add(user.email, user.id);
  for (const token of primaries) if (token.googleEmail) add(token.googleEmail, token.userId);
  for (const row of linked) {
    if (linkedAddressIsProof(row.provider, row.email)) add(row.email, row.userId);
  }
  return owners;
}

/** This person's own proven addresses, for Settings to name. */
export async function provenAddressesFor(userId: string): Promise<string[]> {
  const [user, primary, linked] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    }),
    prisma.userToken.findMany({
      where: { userId, provider: "google" },
      select: { googleEmail: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId, ...WORKING },
      orderBy: { createdAt: "asc" },
      select: { email: true, provider: true },
    }),
  ]);
  const all = [
    ...(user?.emailVerified ? [user.email] : []),
    ...primary.map((token) => token.googleEmail ?? ""),
    ...linked
      .filter((row) => linkedAddressIsProof(row.provider, row.email))
      .map((row) => row.email),
  ];
  // Matched exactly against lowercase senders (above), so only those are named.
  return [...new Set(all)].filter((address) => address && address === address.toLowerCase());
}
