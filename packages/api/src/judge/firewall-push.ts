/**
 * The firewall's PUSH and MEETING notification for one judged email
 * (extracted from email-firewall.ts). The v2 path calls pushForFirewallEmail
 * after writing the item. The v3 live decision (v3/live-judge.ts) runs the
 * same gates before writing, claims a budget slot with the bell row, and then
 * delivers through deliverFirewallPush.
 *
 * push/websocket/attention-override are lazy-imported to avoid a top-level
 * cycle.
 */

import type { NotificationReason } from "@klorn/contract";
import { HIDDEN_CLAIM_TYPE } from "../agentcore/auto-reply-ledger-keys.js";
import { codeMailRingOpenTo, pushQuoteOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { findReingestedHistory } from "../mail/imap-history.js";
import { isImapMessageId } from "../mail/imap-message-id.js";
import { mailCautionFor } from "../mail/mail-caution.js";
import { isVerificationSubject, verificationCodeExpiry } from "../mail/verification-code.js";
import { mailOpenPath } from "../notify/mail-path.js";
import {
  type MailPushLane,
  mailPushContent,
  mailPushPresentation,
  senderDisplayName,
} from "../notify/mail-push-content.js";
import {
  REASON_ITEM_SELECT,
  type ReasonItemRow,
  reasonsForMail,
} from "../notify/notification-reason.js";
import {
  getUserNotificationLanguage,
  type NotificationLanguage,
  notificationCopy,
  URGENT_EMAIL_TITLES,
} from "../notify/notification-strings.js";
import { NOTIFIED_LOOKBACK_MS } from "../notify/urgent-dedup.js";
import { logDbFailure } from "../report-db-failure.js";
import { findRungEmailIds, stampDecisionRang } from "./decision-label.js";
import type { JudgeableEmailRow } from "./email-firewall.js";
import type { PocTier } from "./poc-judge.js";
import { isJudgeV3PolicyEnabled } from "./v3/flags.js";
import type { BellRow } from "./v3/push-budget-gate.js";

// A push for a PUSH-tier email only fires for genuinely recent mail. The
// backfill sweep re-judges emails that arrived while the dyno slept; tiering
// a days-old email in the firewall is right, but firing a stale "urgent" push
// for it is not. The urgent sweep (automation-scheduler.ts) reads the same
// window, so neither path rings stale mail.
export const FIREWALL_PUSH_RECENCY_MS = 6 * 60 * 60 * 1000;
const PUSH_DEDUP_WINDOW_MS = NOTIFIED_LOOKBACK_MS;
// The bell row shares its title (notificationCopy().urgentMailTitle, in the
// user's notification language) with the urgent-priority sweep
// (automation-scheduler.ts) so the two dedup against each other: whichever
// fires first writes the title + "[gmailId]", and the other skips. An email
// that is both keyword-URGENT and judge-PUSH gets exactly one push. The dedupe
// reads match URGENT_EMAIL_TITLES (every language plus the legacy English
// title), so a language switch or this change's deploy never re-rings a mail.
// The sweep rings mail whose open item is PUSH (urgentSweepItemIdsFailClosed): a
// safety net for PUSH mail this path did not ring. The one other lane it rings is
// QUEUE mail the keyword fallback placed when the judge's LLM did not run, which
// this path never rings. MEETING rings only from this path.

/**
 * The earliest notification that may count as "already pushed" for this email. The
 * 7-day window for every id. For an IMAP id also not before the row was created: a
 * repair (step B2b, imap-uidvalidity-reset.ts) re-keys the old row and a NEW message
 * can then arrive under the same id, which the old row's `[id]` marker must not
 * silence. The urgent sweep applies the same rule (notify/urgent-dedup.ts). Gmail ids
 * read nothing more and get exactly the window they had.
 */
async function pushDedupeFloor(email: JudgeableEmailRow): Promise<Date> {
  const windowStart = new Date(Date.now() - PUSH_DEDUP_WINDOW_MS);
  if (!isImapMessageId(email.gmailId)) return windowStart;
  const row = await prisma.emailMessage.findUnique({
    where: { id: email.id },
    select: { createdAt: true },
  });
  return row && row.createdAt.getTime() > windowStart.getTime() ? row.createdAt : windowStart;
}

/**
 * The gates every firewall push passes first, spending no budget: the 6h
 * recency rule, the IMAP re-ingest skip, the ledger's "already rang" fact and
 * the 7-day bell-row dedupe. A cleared bell row (clearedAt) still counts: it
 * is kept, not deleted. `policyUser`: for a user under policy v3, a cleared
 * bell hides interrupt-budget slot rows (type "claim") instead, and they still
 * mark the mail as already pushed.
 */
export async function firewallPushGatesPass(
  userId: string,
  email: JudgeableEmailRow,
  policyUser: boolean,
): Promise<boolean> {
  const ageMs = Date.now() - email.receivedAt.getTime();
  if (ageMs > FIREWALL_PUSH_RECENCY_MS) {
    // Suppressing a stale PUSH is intentional (dyno slept, or a late manual sync
    // / backfill surfaced old mail), but it must not be silent: this is the
    // first thing to check when a PUSH-tier email fired no alarm. push.ts logs
    // every other suppression reason; this early return is the one blind spot.
    console.log(
      `[PUSH] Firewall PUSH suppressed (stale: ${Math.round(ageMs / 3_600_000)}h old) ` +
        `for email ${email.gmailId} user ${userId}`,
    );
    return false;
  }

  // Step B2b: mail a UIDVALIDITY repair re-ingested is history the user was already
  // told about. It is judged like any row, but it does not push. Gmail ids read nothing.
  const history = await findReingestedHistory(userId, [email]);
  if (history.has(email.id)) {
    console.log(
      `[PUSH] Firewall PUSH suppressed (re-ingested after an IMAP UIDVALIDITY repair) ` +
        `for email ${email.gmailId} user ${userId}`,
    );
    return false;
  }

  // Rang already (this path, the urgent sweep or a quiet-hours summary): the
  // ledger's per-mail fact, which no bell action erases. The bell-row marker
  // below still covers an interrupt the hold gates held (no ring recorded).
  if ((await findRungEmailIds(userId, [email.id])).has(email.id)) {
    console.log(
      // The row id, not gmailId: an IMAP gmailId carries the mailbox address.
      `[PUSH] Firewall PUSH deduped (already rang) for email ${email.id} user ${userId}`,
    );
    return false;
  }

  const id = email.gmailId;
  const since = await pushDedupeFloor(email);
  const already = await prisma.notification.findFirst({
    where: {
      userId,
      type: policyUser ? { in: ["email", HIDDEN_CLAIM_TYPE] } : "email",
      title: { in: [...URGENT_EMAIL_TITLES] },
      // Match the gmailId as a COMPLETE token inside a `[id1,id2,…]` marker
      // (a firewall single push or an urgent-sweep batch share this title),
      // bounded by the bracket/comma delimiters. A bare `contains` substring-
      // matched, so a Naver IMAP id like `…:5` falsely deduped against a longer
      // `…:53` already sitting in a marker — silently suppressing a legitimate
      // Naver PUSH. Gmail ids are non-nesting hex, but Naver UIDs are
      // sequential integers, so the substring nesting is real for that source.
      OR: [
        { message: { contains: escapeLikePattern(`[${id}]`) } },
        { message: { contains: escapeLikePattern(`[${id},`) } },
        { message: { contains: escapeLikePattern(`,${id},`) } },
        { message: { contains: escapeLikePattern(`,${id}]`) } },
      ],
      createdAt: { gte: since },
    },
    select: { id: true },
  });
  if (already) {
    console.log(
      `[PUSH] Firewall PUSH deduped (already notified within ${PUSH_DEDUP_WINDOW_MS / 86_400_000}d) ` +
        `for email ${email.gmailId} user ${userId}`,
    );
    return false;
  }
  return true;
}

/**
 * The bell row / live frame message. Subject as the mail wrote it, the
 * sender's display name (or bare address) as senderDisplayName reads it; only
 * Klorn's stand-in is translated. Its shape is unchanged by decision N1: the
 * bell row message carries the dedupe marker.
 */
function pushBody(email: JudgeableEmailRow, language: NotificationLanguage): { body: string } {
  if (isVerificationSubject(email.subject)) {
    return { body: notificationCopy(language).verificationEmail };
  }
  const sender = senderDisplayName(email.from);
  const subject = email.subject || notificationCopy(language).noSubject;
  return { body: `${sender}: ${subject}`.slice(0, 200) };
}

interface OpenMailItem {
  id: string;
  lane: MailPushLane;
  reason: NotificationReason | null;
}

/**
 * The mail's open firewall item: its id (native deep link, Telegram buttons),
 * its lane (MEETING picks the meeting action set; anything else rings as PUSH)
 * and why it rang (notify/notification-reason.ts): the verified quote for a
 * user under policy v3, else the judge's reason in the user's language. Null
 * when no open item exists: the push still rings.
 */
async function findOpenMailItem(
  userId: string,
  email: JudgeableEmailRow,
  language: NotificationLanguage,
): Promise<OpenMailItem | null> {
  let row: ({ id: string } & ReasonItemRow) | null;
  try {
    row = await prisma.attentionItem.findFirst({
      where: { userId, source: "EMAIL", sourceId: email.id, status: "OPEN" },
      select: { id: true, ...REASON_ITEM_SELECT },
    });
  } catch (err) {
    logDbFailure("[PUSH] open firewall item lookup failed", err);
    return null;
  }
  if (!row) return null;
  return {
    id: row.id,
    lane: row.tier === "MEETING" ? "MEETING" : "PUSH",
    reason: await mailReason(userId, email, row, language),
  };
}

/**
 * Why it rang. Its own failure (a body read for a policy-v3 quote check)
 * costs only the reason line: the lane and item id still go out.
 */
async function mailReason(
  userId: string,
  email: JudgeableEmailRow,
  item: ReasonItemRow,
  language: NotificationLanguage,
): Promise<NotificationReason | null> {
  try {
    const reasons = await reasonsForMail(
      userId,
      [{ id: email.id, subject: email.subject, body: email.body, snippet: email.snippet }],
      new Map([[email.id, item]]),
      { language, now: new Date(), policyUser: isJudgeV3PolicyEnabled(userId) },
    );
    return reasons.get(email.id) ?? null;
  } catch (err) {
    logDbFailure("[PUSH] firewall reason lookup failed", err);
    return null;
  }
}

/**
 * The bell row, titled in the user's notification language. It carries the
 * [gmailId] dedup marker, read back by both this path and the urgent-priority
 * sweep, the mail's id, read back by the Windows desktop catch-up (decision
 * N6) and by the reader routes that mark it read once the mail is opened
 * (notify/email-bell.ts), and the link a bell click opens: the mail itself.
 */
export function firewallBellRow(email: JudgeableEmailRow, language: NotificationLanguage): BellRow {
  return {
    type: "email",
    title: notificationCopy(language).urgentMailTitle,
    message: `${pushBody(email, language).body} [${email.gmailId}]`,
    sourceEmailId: email.id,
    link: mailOpenPath(email.id),
  };
}

/**
 * The mail's provider thread id (NT0 `threadId`): from the row when the caller
 * selected it, else one read by id. Best-effort: a failed read rings without it.
 */
async function mailThreadId(userId: string, email: JudgeableEmailRow): Promise<string | null> {
  if (email.threadId !== undefined) return email.threadId;
  try {
    const row = await prisma.emailMessage.findFirst({
      where: { id: email.id, userId },
      select: { threadId: true },
    });
    return row?.threadId ?? null;
  } catch (err) {
    logDbFailure("[FIREWALL-PUSH] thread id read failed", err, { ids: { userId } });
    return null;
  }
}

/**
 * Ring for a bell row already written: the open clients, then device push.
 * When the push gets past every hold gate, the mail's ledger row records the
 * ring (DecisionLabel.rangAt, the IP24 denominator).
 */
export async function deliverFirewallPush(
  userId: string,
  email: JudgeableEmailRow,
  notification: { id: string; createdAt: Date },
  language?: NotificationLanguage,
): Promise<void> {
  const lang = language ?? (await getUserNotificationLanguage(userId));
  const { body } = pushBody(email, lang);
  const [{ pushNotification }, { sendPushNotification }, { desktopAlertTag }] = await Promise.all([
    import("../websocket.js"),
    import("../notify/push.js"),
    import("../notify/desktop-alert.js"),
  ]);

  // Decision N1: sender-only title, subject + the judge's reason, opens the
  // mail, and the lane + language pick the action set on every channel.
  const item = await findOpenMailItem(userId, email, lang);
  const input = {
    from: email.from,
    subject: email.subject,
    reason: item?.reason,
    language: lang,
    allowQuote: pushQuoteOpenTo(userId),
  };
  const content = mailPushContent(input);
  // NT0: the same mail as structured fields, for every channel that reads them.
  const presentation = mailPushPresentation({
    ...input,
    lane: item?.lane ?? "PUSH",
    threadId: await mailThreadId(userId, email),
    codeExpiresAt: verificationCodeExpiry(email, new Date()),
  });

  pushNotification(userId, {
    id: notification.id,
    type: "email",
    title: notificationCopy(lang).urgentMailTitle,
    message: body,
    createdAt: notification.createdAt.toISOString(),
    // The bell row a live frame adds opens the mail, as the stored row does.
    link: mailOpenPath(email.id),
    // PUSH lane → OS banner in the desktop shell, under the Web Push gate,
    // with the same N1 content and a click that opens the mail.
    ...(await desktopAlertTag(userId, "push")),
    mail: { emailId: email.id, ...content },
    ...presentation,
  });

  const summary = await sendPushNotification(
    userId,
    {
      ...content,
      url: mailOpenPath(email.id),
      attentionItemId: item?.id,
      lane: item?.lane ?? "PUSH",
      language: lang,
      // Native deep link (push.ts hands it to FCM / APNs only). No
      // pendingActionId: a reply draft for this mail, if any, is proposed after
      // the judge, so none exists yet at this point.
      emailId: email.id,
      // Web push tags its OS notification with the bell row, as the tab does.
      bellNotificationId: notification.id,
      presentation,
    },
    "email_urgent",
    // The firewall's PUSH / MEETING decision: one of the four interrupt
    // callers (push-bucket.ts, push-interrupt-callers-guard.test.ts).
    { bucket: "interrupt" },
  );
  if (summary.dispatchedAt) await stampDecisionRang(userId, [email.id], summary.dispatchedAt);
}

/**
 * Send a push for an email the judge tiered PUSH or MEETING, outside the
 * interrupt budget: the v2 path, and MEETING on the v3 path. Recency-guarded,
 * re-ingest-guarded and deduped. sendPushNotification applies the quiet-hours
 * / rate-limit / Telegram gates, so they are not re-checked here.
 */
export async function pushForFirewallEmail(
  userId: string,
  email: JudgeableEmailRow,
  policyUser: boolean,
): Promise<"sent" | "skipped"> {
  if (!(await firewallPushGatesPass(userId, email, policyUser))) return "skipped";
  const language = await getUserNotificationLanguage(userId);
  const notification = await prisma.notification.create({
    data: { userId, ...firewallBellRow(email, language) },
    select: { id: true, createdAt: true },
  });
  await deliverFirewallPush(userId, email, notification, language);
  return "sent";
}

/**
 * Ring for a mail that carries a live sign-in code the judge did not find
 * urgent: the user is waiting for it, and a push is where it can be copied. Only
 * while CODE_MAIL_RING_ENABLED is open to the user, never for a mail the judge
 * silenced (a blocked sender), through the same gates as any firewall push.
 * The caller leaves out a mail read as phishing; codeSenderHolds refuses the rest.
 */
export async function pushForCodeEmail(
  userId: string,
  email: JudgeableEmailRow,
  tier: PocTier,
  judged: { policyUser: boolean; factsRead: boolean },
): Promise<"sent" | "skipped"> {
  if (tier === "SILENT" || !codeMailRingOpenTo(userId)) return "skipped";
  if (email.labels.includes("SPAM") || !verificationCodeExpiry(email, new Date())) return "skipped";
  if (!(await codeSenderHolds(userId, email.id, judged.factsRead))) return "skipped";
  return pushForFirewallEmail(userId, email, judged.policyUser);
}

/** Someone who first wrote today is not a known sender yet. */
const KNOWN_SENDER_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * A false "your code is" mail must not ring. Never with a failed DMARC check or
 * a caution on the mail. A passed check shows only that the domain is the
 * sender's own, and a model that read it (`factsRead`) can be wrong: with one of
 * the two missing, the address must have written before. With both missing, never.
 */
async function codeSenderHolds(
  userId: string,
  emailId: string,
  factsRead: boolean,
): Promise<boolean> {
  const mail = await prisma.emailMessage.findFirst({
    where: { id: emailId, userId },
    select: {
      id: true,
      from: true,
      fromAddress: true,
      subject: true,
      body: true,
      receivedAt: true,
      dmarcPass: true,
    },
  });
  if (!mail || mail.dmarcPass === false) return false;
  const passed = mail.dmarcPass === true;
  if (!factsRead && !passed) return false;
  if (!(factsRead && passed) && !(await wroteBefore(userId, mail))) return false;
  return (await mailCautionFor(userId, mail)) === null;
}

/** Mail from the same address that is at least a day older, outside spam. */
async function wroteBefore(
  userId: string,
  mail: { from: string; fromAddress: string | null; receivedAt: Date },
): Promise<boolean> {
  const fromAddress = mail.fromAddress ?? extractEmailAddress(mail.from);
  if (!fromAddress) return false;
  const earlier = await prisma.emailMessage.findFirst({
    where: {
      userId,
      fromAddress,
      receivedAt: { lt: new Date(mail.receivedAt.getTime() - KNOWN_SENDER_AGE_MS) },
      NOT: { labels: { has: "SPAM" } },
    },
    select: { id: true },
  });
  return earlier !== null;
}
