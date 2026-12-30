/**
 * Copying a sign-in code from a notification, for every mailbox (Gmail, Outlook,
 * IMAP). Discovery answers opaque ids; the code itself is read only on the user's
 * copy action, for 10 minutes after the mail arrived, while it is in the inbox.
 */

import type { CodeEnterResponse } from "@klorn/contract";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { parseSingleAddress } from "../mail/single-address.js";
import {
  parseVerificationCode,
  VERIFICATION_CODE_TTL_MS,
  verificationCodeExpiry,
} from "../mail/verification-code.js";
import { codeEnterSites } from "./code-enter-sites.js";
import { evaluateNotificationGate } from "./notification-prefs.js";

/** A code is announced only this soon after Klorn first saw the mail. */
const ANNOUNCE_MS = 3 * 60_000;
const MAX_SCAN = 30;
const MAX_ALERTS = 5;

function liveMail(userId: string, now: Date) {
  return {
    userId,
    receivedAt: { gt: new Date(now.getTime() - VERIFICATION_CODE_TTL_MS), lte: now },
    labels: { has: "INBOX" },
    NOT: { labels: { hasSome: ["SPAM", "TRASH", "SENT", "DRAFT"] } },
  };
}

const SELECT = {
  id: true,
  gmailId: true,
  subject: true,
  snippet: true,
  body: true,
  receivedAt: true,
  createdAt: true,
} as const;

export async function listDesktopVerificationCodes(userId: string, now = new Date()) {
  const gate = await evaluateNotificationGate(userId, "email_urgent", now);
  if (!gate.allowed) return [];
  const emails = await prisma.emailMessage.findMany({
    where: {
      ...liveMail(userId, now),
      createdAt: { gt: new Date(now.getTime() - ANNOUNCE_MS), lte: now },
      isRead: false,
      AND: {
        OR: ["code", "password", "passcode", "otp", "인증", "일회용"].map((term) => ({
          subject: { contains: escapeLikePattern(term), mode: "insensitive" as const },
        })),
      },
    },
    select: SELECT,
    orderBy: { receivedAt: "desc" },
    take: MAX_SCAN,
  });
  return emails
    .flatMap((mail) => {
      const expiresAt = verificationCodeExpiry(mail, now);
      return expiresAt ? [{ id: mail.id, expiresAt: expiresAt.toISOString() }] : [];
    })
    .slice(0, MAX_ALERTS);
}

export interface ReadCode {
  code: string;
  expiresAt: string;
  mail: { id: string; gmailId: string; createdAt: Date };
}

/**
 * Whether the same sender sent a newer live code to the same mailbox: sites
 * void the older one. Both mails must have passed DMARC for the same address, so
 * a mail that only claims the address never retires a real code.
 */
async function hasNewerCode(
  userId: string,
  mail: {
    from: string;
    dmarcPass: boolean | null;
    receivedAt: Date;
    linkedInboxAccountId: string | null;
  },
  now: Date,
): Promise<boolean> {
  const address = mail.dmarcPass === true ? parseSingleAddress(mail.from)?.toLowerCase() : null;
  if (!address) return false;
  const newer = await prisma.emailMessage.findMany({
    where: {
      ...liveMail(userId, now),
      receivedAt: { gt: mail.receivedAt, lte: now },
      linkedInboxAccountId: mail.linkedInboxAccountId,
      dmarcPass: true,
      from: { contains: escapeLikePattern(address), mode: "insensitive" },
    },
    select: { ...SELECT, from: true },
    orderBy: { receivedAt: "desc" },
    take: MAX_SCAN,
  });
  return newer.some(
    (other) =>
      parseSingleAddress(other.from)?.toLowerCase() === address &&
      verificationCodeExpiry(other, now) !== null,
  );
}

/**
 * Where the code of this mail may be typed (CODE_ENTER), never the code. Null
 * when it has no live code, as for a foreign mail, or a newer one replaced it.
 */
export async function readCodeEnterSites(
  userId: string,
  id: string,
  now = new Date(),
): Promise<CodeEnterResponse | null> {
  const mail = await prisma.emailMessage.findFirst({
    where: { ...liveMail(userId, now), id },
    select: { ...SELECT, from: true, dmarcPass: true, linkedInboxAccountId: true },
  });
  if (!mail || verificationCodeExpiry(mail, now) === null) return null;
  if (await hasNewerCode(userId, mail, now)) return null;
  return codeEnterSites(mail);
}

/**
 * A listed code, marked when the notification may offer Enter for it. A lookup
 * that fails leaves the mark out: Copy code never depends on it.
 */
export async function withCodeEnter<T extends { id: string }>(
  userId: string,
  item: T,
): Promise<T & { enter?: true }> {
  const sites = await readCodeEnterSites(userId, item.id).catch(() => null);
  return sites ? { ...item, enter: true } : item;
}

/** Fetch on the user's explicit copy action; stale, foreign, and unrecognized mail look alike. */
export async function readDesktopVerificationCode(
  userId: string,
  id: string,
  now = new Date(),
): Promise<ReadCode | null> {
  const mail = await prisma.emailMessage.findFirst({
    where: { ...liveMail(userId, now), id },
    select: SELECT,
  });
  if (!mail) return null;
  const code = parseVerificationCode(mail.subject, mail.snippet, mail.body);
  const expiresAt = verificationCodeExpiry(mail, now);
  if (code === null || expiresAt === null) return null;
  return {
    code,
    expiresAt: expiresAt.toISOString(),
    mail: { id: mail.id, gmailId: mail.gmailId, createdAt: mail.createdAt },
  };
}
