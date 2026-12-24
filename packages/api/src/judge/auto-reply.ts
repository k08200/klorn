/**
 * Auto-replies are INFO (flag JUDGE_AUTO_REPLY_INFO, default OFF;
 * docs/judge/lane-standard.md rule I7, baseline row "I7 (auto-replies): 0 of
 * 30 right").
 *
 * An out-of-office note or a "we received your request" acknowledgement comes
 * from a person's address, so no sender list knows it is a machine speaking,
 * and the model reads it as a person's mail in QUEUE. The sending server says
 * what it is: Auto-Submitted: auto-replied (RFC 3834), Precedence: auto_reply
 * or X-Autoreply. When those headers were not captured, the subject prefix
 * mail clients write ("Automatic reply:", "[자동응답]", "自动回复：") is used.
 *
 * A bounce is also "auto-replied" under the RFC and is NOT a record: a mail
 * the user sent did not arrive (standard Q5). Bounces are left to the judge.
 */

import { boundedFromValue, extractEmailAddress } from "../mail/email-address.js";
import { dynamicFlag } from "../ops/feature-flags.js";

export const JUDGE_AUTO_REPLY_INFO_FLAG = "JUDGE_AUTO_REPLY_INFO";

/** Default OFF. Read per call. */
export function isJudgeAutoReplyInfoEnabled(): boolean {
  return dynamicFlag(process.env, JUDGE_AUTO_REPLY_INFO_FLAG);
}

export const AUTO_REPLY_INFO_REASON = "Automatic reply — nothing to answer";

export interface AutoReplyHeaders {
  autoSubmitted?: string | null;
  precedence?: string | null;
  xAutoreply?: string | null;
  xAutorespond?: string | null;
}

/** The sending server marked the mail as an automatic reply. */
export function headersSayAutoReply(headers: AutoReplyHeaders | null | undefined): boolean {
  if (!headers) return false;
  const auto = (headers.autoSubmitted ?? "").trim().toLowerCase();
  if (auto.startsWith("auto-replied")) return true;
  if ((headers.precedence ?? "").trim().toLowerCase() === "auto_reply") return true;
  return Boolean(headers.xAutoreply?.trim() || headers.xAutorespond?.trim());
}

/** The prefix a mail client puts on an automatic reply's subject. */
const AUTO_REPLY_SUBJECT_RE =
  /^\s*(?:(?:automatic|auto(?:mated)?)[ -]?repl(?:y|ies)\s*:|auto(?:matic)?[ -]?response\s*:|out of (?:the )?office\s*[:\-–—]|ooo\s*:|\[\s*(?:자동 ?(?:응답|회신)|부재 ?중)\s*\]|자동 ?(?:응답|회신)\s*[:：]|[[【(（]\s*(?:自动回复|自動回覆|自动答复)\s*[\]】)）]|(?:自动回复|自動回覆|自动答复)\s*[:：])/i;

/** A bounce: the user's own mail did not arrive. */
const BOUNCE_SENDER_RE = /^(?:mailer-daemon|postmaster)@/i;
const BOUNCE_SUBJECT_RE =
  /delivery status notification|undeliver(?:able|ed)|returned mail|mail delivery (?:failed|failure|subsystem)|delivery (?:has )?failed|failure notice|반송|전송 ?실패|배달(?:되지| 실패)|退信|无法送达|投递失败/i;

export interface AutoReplyMail {
  from?: string | null;
  subject?: string | null;
  /** True when the received headers mark an automatic reply; null when unknown. */
  autoReplied?: boolean | null;
}

export function isBounce(email: AutoReplyMail): boolean {
  const address = boundedFromValue(extractEmailAddress(email.from ?? ""));
  return BOUNCE_SENDER_RE.test(address) || BOUNCE_SUBJECT_RE.test(email.subject ?? "");
}

/** An out-of-office note or an acknowledgement, and not a bounce. */
export function isAutoReply(email: AutoReplyMail): boolean {
  if (isBounce(email)) return false;
  return email.autoReplied === true || AUTO_REPLY_SUBJECT_RE.test(email.subject ?? "");
}
