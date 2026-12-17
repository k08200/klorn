/**
 * The user's own reply that promises something ("I'll send it by Thursday",
 * "내일까지 보내드릴게요") becomes an OPEN USER commitment (DUE_DIGEST,
 * deadline plan decision 4, signal 1). Before this nothing read the user's
 * sends for promises: commitment ingestion only sees received mail
 * (judge/email-firewall.ts), so the ledger never held what the user promised.
 *
 * Two sources call it with the text they have: a reply sent through Klorn
 * (mail/reply-send.ts, the whole body) and a send found in the Gmail Sent
 * folder (mail/sent-messages.ts, Gmail's snippet: the start of the new text).
 * Quoted history is cut first, so a promise the OTHER side made and the user
 * quoted is not read as the user's.
 *
 * The row is anchored on the mail the user answered (sourceId), in the same
 * thread AND account, so the account threads through like every other
 * commitment (completion and due-source both key on it). Its dedupKey names
 * the send ("reply:<inbox>:<message id>:<hash>"): commitment-completion.ts
 * reads it back so the promise itself never counts as the evidence that a
 * commitment in its thread was kept ("a reply that is a promise is the new
 * commitment, not completion").
 *
 * A suggestion like every mined row (confidence below 0.7): it never rings on
 * its own; the daily due-soon bundle is its alert. Fail-soft: a send that went
 * out must never fail because of this.
 */

import { prisma } from "../db.js";
import { senderEmail } from "../notify/notification-format.js";
import { captureDbFailure } from "../report-db-failure.js";
import { getUserTimeZone } from "../user-timezone.js";
import { pickDueAt } from "./commitment-due.js";
import { type CommitmentCandidate, extractCommitmentCandidates } from "./commitment-extractor.js";
import { kindForCandidate } from "./commitment-ingestion.js";
import { upsertCommitment } from "./commitments.js";
import { dueDigestOpenTo } from "./due-digest-flag.js";
import { promiseDedupKey } from "./promise-keys.js";

export { PROMISE_DEDUP_PREFIX, promiseDedupKey, promiseSendIdOf } from "./promise-keys.js";

/** The user's own words, but read by rules: a suggestion until they confirm it. */
export const PROMISE_CONFIDENCE = 0.69;
const MAX_PROMISES_PER_REPLY = 3;
const TITLE_MAX = 120;
const PRIMARY_INBOX = "primary";

/**
 * Where quoted history starts in a reply: "On … wrote:", Korean and Chinese
 * Gmail/Outlook headers, "-----Original Message-----", "From: …" blocks.
 */
const QUOTE_START_RES: readonly RegExp[] = [
  /^\s*On .{0,300}wrote:\s*$/im,
  /^\s*.{0,200}님이 작성:\s*$/m,
  /^\s*.{0,200}写道[:：]\s*$/m,
  /^\s*-{2,}\s*(?:Original Message|Forwarded message|원본 메시지|原始邮件)\s*-{2,}/im,
  /^\s*(?:From|보낸 사람|发件人)\s*[:：]/m,
  // Gmail's snippet (the Sent scan) is one line: the quote header sits inside
  // it, after the user's own words. These need a date to start, so a sentence
  // of the user's own that happens to begin with "On" is not cut.
  /\bOn (?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\.?,?|\d{1,4}[/.-]|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d)[^\n]{0,250}?\bwrote:/i,
  /\d{4}년 ?\d{1,2}월 ?\d{1,2}일[^\n]{0,150}?님이 작성[:：]/,
  /\d{4}年\d{1,2}月\d{1,2}日[^\n]{0,150}?写道[:：]/,
  /-{2,}\s*(?:Original Message|Forwarded message|원본 메시지|原始邮件)\s*-{2,}/i,
];

/** The reply's own text: quoted lines (">") and everything after a quote header dropped. Pure. */
export function ownReplyText(text: string): string {
  let cut = text.length;
  for (const re of QUOTE_START_RES) {
    const m = re.exec(text);
    if (m && m.index < cut) cut = m.index;
  }
  return text
    .slice(0, cut)
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .trim();
}

/** The user's promises in a reply's own text, pure: USER candidates only. */
export function promiseCandidates(text: string): CommitmentCandidate[] {
  const own = ownReplyText(text);
  if (!own) return [];
  return extractCommitmentCandidates(own, { maxCandidates: 10 })
    .filter((c) => c.owner === "USER")
    .slice(0, MAX_PROMISES_PER_REPLY);
}

function compact(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

export interface UserReplySend {
  /** The provider message id of the send (SentMessage.gmailId). */
  messageId: string;
  threadId: string | null;
  /** "primary" or a LinkedInboxAccount id. */
  inbox: string;
  sentAt: Date;
  /** What the user wrote: the body, or Gmail's snippet. */
  text: string;
  /** The mail it answers, when the caller knows it (a reply through Klorn). */
  answeredEmailId?: string;
}

/** The received mail the send answers: the given one, else the thread's latest before it. */
function answeredMail(userId: string, send: UserReplySend) {
  const select = {
    id: true,
    threadId: true,
    from: true,
    subject: true,
    linkedInboxAccountId: true,
  } as const;
  if (send.answeredEmailId) {
    return prisma.emailMessage.findFirst({ where: { userId, id: send.answeredEmailId }, select });
  }
  if (!send.threadId) return Promise.resolve(null);
  return prisma.emailMessage.findFirst({
    where: {
      userId,
      threadId: send.threadId,
      // Gmail thread ids are per account: only the send's own account.
      linkedInboxAccountId: send.inbox === PRIMARY_INBOX ? null : send.inbox,
      receivedAt: { lt: send.sentAt },
      NOT: { labels: { has: "SENT" } },
    },
    orderBy: { receivedAt: "desc" },
    select,
  });
}

/**
 * Record the promises in one of the user's sends. Returns how many ledger rows
 * it wrote. Off for the user, no promise, or no answered mail to anchor on:
 * 0, and no query past the first that tells. Never throws.
 */
export async function ingestUserReplyPromise(userId: string, send: UserReplySend): Promise<number> {
  if (!dueDigestOpenTo(userId)) return 0;
  try {
    const candidates = promiseCandidates(send.text);
    if (candidates.length === 0) return 0;
    const answered = await answeredMail(userId, send);
    if (!answered?.threadId) return 0;
    const timeZone = await getUserTimeZone(userId);
    let written = 0;
    for (const candidate of candidates) {
      const dueText = candidate.dueHint;
      await upsertCommitment(userId, {
        title: compact(candidate.text, TITLE_MAX),
        description: answered.subject ? compact(answered.subject, 180) : null,
        kind: kindForCandidate(candidate),
        owner: "USER",
        madeBy: "USER",
        counterpartyEmail: senderEmail(answered.from) || null,
        // "내일" is read against the send's own time, in the user's zone.
        dueAt: pickDueAt(dueText, null, { referenceDate: send.sentAt, timeZone }),
        dueText,
        sourceType: "EMAIL",
        sourceId: answered.id,
        threadId: answered.threadId,
        evidenceText: compact(candidate.text, 500),
        confidence: PROMISE_CONFIDENCE,
        dedupKey: promiseDedupKey(send.inbox, send.messageId, candidate.text),
      });
      written++;
    }
    return written;
  } catch (err) {
    captureDbFailure("[COMMITMENT] reply promise ingestion failed", err, {
      tags: { scope: "commitment.reply_promise" },
      extra: { userId },
    });
    return 0;
  }
}
