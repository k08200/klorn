import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { parseVerificationCode } from "../mail/verification-code.js";
import { evaluateNotificationGate } from "./notification-prefs.js";

const VALID_MS = 3 * 60_000;
const MAX_SCAN = 30;
const MAX_ALERTS = 5;

async function gmailMailScope(userId: string, now: Date) {
  const accounts = await prisma.linkedInboxAccount.findMany({
    where: { userId, provider: "GOOGLE" },
    select: { id: true },
  });
  const since = new Date(now.getTime() - VALID_MS);
  return {
    userId,
    OR: [
      { linkedInboxAccountId: null },
      { linkedInboxAccountId: { in: accounts.map(({ id }) => id) } },
    ],
    receivedAt: { gt: since, lte: now },
    createdAt: { gt: since, lte: now },
    labels: { has: "INBOX" },
    NOT: { labels: { hasSome: ["SPAM", "TRASH", "SENT", "DRAFT"] } },
  };
}

const SELECT = {
  id: true,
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
      ...(await gmailMailScope(userId, now)),
      isRead: false,
      AND: {
        OR: ["code", "password", "otp", "인증", "일회용"].map((term) => ({
          subject: { contains: escapeLikePattern(term), mode: "insensitive" as const },
        })),
      },
    },
    select: SELECT,
    orderBy: { receivedAt: "desc" },
    take: MAX_SCAN,
  });
  return emails
    .filter(({ subject, snippet, body }) => parseVerificationCode(subject, snippet, body) !== null)
    .slice(0, MAX_ALERTS)
    .map(({ id, receivedAt, createdAt }) => ({
      id,
      expiresAt: new Date(
        Math.min(receivedAt.getTime(), createdAt.getTime()) + VALID_MS,
      ).toISOString(),
    }));
}

/** Fetch on the user's explicit copy action; stale, foreign, and unrecognized mail look alike. */
export async function readDesktopVerificationCode(userId: string, id: string, now = new Date()) {
  const email = await prisma.emailMessage.findFirst({
    where: { ...(await gmailMailScope(userId, now)), id },
    select: SELECT,
  });
  return email ? parseVerificationCode(email.subject, email.snippet, email.body) : null;
}
