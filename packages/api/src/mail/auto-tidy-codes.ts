/**
 * Auto-tidy for sign-in codes: 10 minutes after it arrived, a mail whose code
 * the strict matcher reads (mail/verification-code.ts) goes to Trash, read or
 * not. Anything else stays: a starred or answered mail, Meeting mail, one from a
 * sender the user wrote to or raised, one with a file, one that also warns about
 * the account, and one whose facts name another transaction. Missing facts do not
 * keep it (the matcher alone proves the code), except in Push: there the facts must
 * say it is a code and nothing else.
 */

import { mailAutoTidyReach } from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { endIfStopping, finishAlways } from "../handover/stop-signal.js";
import { contextReader } from "./auto-tidy-context.js";
import { DAY_MS, moveToTrash, notInLedger, reportTidyFailure, roomLeft } from "./auto-tidy-move.js";
import type { TidyContext } from "./auto-tidy-rule.js";
import { usersTidying } from "./auto-tidy-settings.js";
import { withBodies } from "./mail-text-cache.js";
import { parseVerificationCode, VERIFICATION_CODE_TTL_MS } from "./verification-code.js";

export const CODE_MAIL_TTL_MS = VERIFICATION_CODE_TTL_MS;
export const CODE_SWEEP_INTERVAL_MS = 60 * 1000;
/** Every subject the matcher accepts has one of these. */
const SUBJECT_WORDS = [
  "code",
  "password",
  "passcode",
  "otp",
  "인증",
  "일회용",
  "验证码",
  "校验码",
  "动态码",
  "登录码",
  "动态密码",
  "一次性密码",
];

function protects(context: TidyContext): boolean {
  const { facts, tier } = context;
  const plainCode = facts?.transaction?.kind === "code" && facts.risk.length === 0;
  return (
    tier === "MEETING" ||
    (tier === "PUSH" && !plainCode) ||
    context.raisedSender ||
    context.wroteToSender ||
    context.repliedInThread ||
    context.hasAutonomyGrant ||
    context.hasFileAttachment ||
    (facts !== null &&
      (facts.risk.length > 0 || (facts.transaction !== null && facts.transaction.kind !== "code")))
  );
}

export async function tidyCodes(userId: string, since: Date, now: Date): Promise<number> {
  const expired = new Date(now.getTime() - CODE_MAIL_TTL_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      receivedAt: { gte: since > dayAgo ? since : dayAgo, lte: expired },
      createdAt: { lte: expired },
      isStarred: false,
      repliedAt: null,
      NOT: { labels: { hasSome: ["SPAM", "TRASH"] } },
      OR: SUBJECT_WORDS.map((word) => ({
        subject: { contains: escapeLikePattern(word), mode: "insensitive" as const },
      })),
    },
    select: {
      id: true,
      gmailId: true,
      from: true,
      threadId: true,
      subject: true,
      snippet: true,
      updatedAt: true,
    },
    orderBy: { receivedAt: "asc" },
  });
  // Only the text of mail still to decide on, and of that only what changed.
  const undecided = await withBodies(userId, await notInLedger(userId, rows));
  const fresh = undecided.filter(
    (row) => parseVerificationCode(row.subject, row.snippet, row.body) !== null,
  );
  if (fresh.length === 0) return 0;
  const contextOf = await contextReader(userId, fresh, now);
  const targets = fresh
    .filter((mail) => !protects(contextOf(mail)))
    .slice(0, await roomLeft(userId, now));
  let moved = 0;
  for (const mail of targets) {
    endIfStopping();
    if (await finishAlways(() => moveToTrash(userId, mail, "code"))) moved += 1;
  }
  return moved;
}

let sweeping = false;

/** One sweep over every user who turned it on. Never rejects. */
export async function sweepCodeMail(now = new Date()): Promise<void> {
  if (sweeping || mailAutoTidyReach().kind === "none") return;
  sweeping = true;
  try {
    for (const { userId, since } of await usersTidying("codes")) {
      endIfStopping();
      try {
        const moved = await tidyCodes(userId, since, now);
        if (moved > 0) console.log(`[AUTO-TIDY] codes moved=${moved}`);
      } catch (err) {
        reportTidyFailure("codes", err, { userId });
      }
    }
  } catch (err) {
    reportTidyFailure("codes", err, {});
  } finally {
    sweeping = false;
  }
}
