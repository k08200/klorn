/**
 * Work or personal, when the person has not said for the item: what they said the
 * mailbox is for (LinkedInboxAccount.purpose, User.primaryInboxPurpose), else a mailbox at a company's own
 * domain is work and one at a public mail service is personal. An item from a mail
 * takes the mailbox that mail lives in; one typed in takes the user's own address.
 * They can change it on every item.
 */

import type { TaskArea } from "@prisma/client";
import { prisma } from "../../db.js";
import { extractEmailAddress } from "../../mail/email-address.js";
import { isPublicMailboxDomain } from "../../mail/public-mailbox-domains.js";

export function areaOfAddress(address: string | null | undefined): TaskArea {
  const domain = extractEmailAddress(address ?? "")
    .split("@")[1]
    ?.toLowerCase();
  return domain && !isPublicMailboxDomain(domain) ? "WORK" : "PERSONAL";
}

function areaOfPurpose(purpose: string | null): TaskArea | null {
  if (purpose === "work") return "WORK";
  return purpose === "personal" ? "PERSONAL" : null;
}

/** Null = the primary account. */
export type AreaOfAccount = (linkedInboxAccountId: string | null) => TaskArea;

export async function areasOf(userId: string): Promise<AreaOfAccount> {
  const [user, linked] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, primaryInboxPurpose: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId },
      select: { id: true, email: true, purpose: true },
    }),
  ]);
  const own = areaOfPurpose(user?.primaryInboxPurpose ?? null) ?? areaOfAddress(user?.email);
  const byAccount = new Map(
    linked.map((a) => [a.id, areaOfPurpose(a.purpose) ?? areaOfAddress(a.email)]),
  );
  return (id) => (id ? (byAccount.get(id) ?? own) : own);
}
