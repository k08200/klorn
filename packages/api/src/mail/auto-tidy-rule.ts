/**
 * Auto-tidy's promotion rule (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md
 * §3). Pure: no DB, no clock, no model call. Certain or nothing: every condition
 * must hold, and anything unknown keeps the mail. The judge does not read this
 * file and this file never changes a lane.
 */

import { isClearMarketing } from "../judge/keyword-policy.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";

export type TidyEvidence = "list_header" | "promotions_label" | "ad_marker";

export interface TidyMail {
  from: string;
  subject: string;
  labels: readonly string[];
  isStarred: boolean;
  isRead: boolean;
  /** When Klorn itself marked it read on arrival; null = any read is the user's. */
  autoReadAt: Date | null;
  repliedAt: Date | null;
  hasListHeader: boolean;
}

/** What is known about the mail beyond its own row. */
export interface TidyContext {
  /** The judged lane, or null when the mail was not judged. */
  tier: string | null;
  /** The user pinned the sender, moved its mail, or has a rule, to a higher lane. */
  raisedSender: boolean;
  wroteToSender: boolean;
  repliedInThread: boolean;
  hasAutonomyGrant: boolean;
  hasFileAttachment: boolean;
  /** Valid model facts, or null when there are none. */
  facts: FactsV1 | null;
}

export type KeepReason =
  | "spam_or_trash"
  | "reply"
  | "record_subject"
  | "service_notice"
  | "no_bulk_evidence"
  | "not_marketing"
  | "newsletter"
  | "lane"
  | "starred"
  | "read"
  | "raised_sender"
  | "wrote_to_sender"
  | "replied_in_thread"
  | "autonomy_grant"
  | "file_attachment"
  | "transaction"
  | "asks"
  | "no_facts";

/**
 * `match`: a promotion sent to many. `not_bulk`: a promotion that reads as
 * written to the user; it only goes when the user chose that for the sender.
 */
export type TidyDecision =
  | { outcome: "keep"; reason: KeepReason }
  | { outcome: "match" | "not_bulk" };

/**
 * The label Korean law requires at the start of a commercial mail's subject. At
 * the start only: "Re: (광고)" and "Fwd: (광고)" come from a person.
 */
const AD_MARKER_RE = /^\s*(?:\(광고\)|\[광고\])/;
const REPLY_RE = /^\s*(?:re|답장|회신|回复|答复)\s*(?:\[\d+\])?\s*[:：]/i;
/**
 * Mail worth keeping that shops also send as "promotions": payments, orders,
 * deliveries, bookings. A subject with the legal ad label is an advertisement by
 * law and is not checked.
 */
const RECORD_RE =
  /송금|입금|출금|환불|결제\s*(?:완료|내역|실패|확인)|주문\s*(?:확인|완료|접수|번호)|배송\s*(?:완료|시작|출발|조회|안내)|예약\s*(?:확인|완료|번호)|확정|\b(?:receipts?|refund(?:s|ed)?|payment\s+(?:received|failed|confirm\w*|method)|order\s+(?:confirm\w*|number|status|update|#)|your\s+order\s+(?:is|has|was)|your\s+(?:\w+\s+){0,3}account\s+(?:is|has|was|will)|shipped|delivered|out\s+for\s+delivery|tracking|booking|reservation|itinerary|warranty|cancel(?:led|ed|lation)|verify)\b/i;
/**
 * More of the same: the first mail after signing up, which often holds the setup
 * steps ("welcome back" is a sales line and is not one), and mail about the
 * user's own health care. Not checked under the ad label either.
 */
const PERSONAL_RES = [
  /\bwelcome\b(?!\s+back)|환영합니다|환영해요|환영드|가입\s*(?:완료|축하|을\s*(?:축하|환영))|欢迎/i,
  /검사\s*결과|검진\s*결과|진료|처방|\b(?:(?:test|lab)\s+results?|appointments?|prescriptions?)\b/i,
];
/**
 * What a service must tell its users, from the same sender as its news: changes to
 * the price, plan, terms or account, money due, security. Kept whatever the sender
 * is about and even under the ad label.
 */
const NOTICE_RES = [
  // Price, plan and subscription: a change, a renewal, an end.
  /(?:요금|가격|이용료|구독료|수수료|요금제|플랜|멤버십|구독|이용권|무료\s*체험)[^,!?]{0,20}(?:변경|인상|조정|갱신|만료|종료|연장)/,
  /\b(?:pric(?:e|es|ing)|plans?|fees?|rates?|billing|subscriptions?|memberships?)\b[^!?]{0,40}\b(?:chang(?:e|es|ed|ing)|increas(?:e|es|ed|ing)|updat(?:e|es|ed|ing)|adjust\w*)\b/i,
  /\b(?:chang(?:e|es|ing)|increas(?:e|es|ing)|updat(?:e|es|ing)|adjust\w*)\s+(?:to|of|in|our|your|the)\b[^!?]{0,30}\b(?:pric(?:e|es|ing)|plans?|fees?|rates?|billing|subscriptions?|memberships?)\b/i,
  /\b(?:plans?|subscriptions?|memberships?|trials?|licen[cs]es?|domains?|accounts?)\b[^!?]{0,40}\b(?:renew\w*|expir\w*|end(?:s|ed|ing)?|laps\w*)\b/i,
  /\b(?:renewal|auto-?renew\w*|billing|invoices?|statements?|payment\s+due|past\s+due|overdue)\b/i,
  /청구|영수증|명세서|납부|미납|연체|자동\s*(?:결제|이체|납부)|정기\s*결제/,
  // Terms and policies.
  /약관|개인정보|(?:운영|이용)\s*정책|정책\s*(?:변경|개정|업데이트)/,
  /\bterms\b[^!?]{0,20}\b(?:of|and|conditions?|chang\w*|updat\w*)\b|\b(?:updat\w*|chang\w*)\b[^!?]{0,30}\b(?:terms|polic(?:y|ies)|agreements?)\b|\bprivacy\s+(?:policy|notice)\b|\bpolicy\s+(?:update|change)s?\b/i,
  // The account, or the service itself, closing.
  /(?:계정|회원)[^,!?]{0,20}(?:정지|해지|탈퇴|삭제|폐쇄|잠금|제한|전환)|휴면|해지|서비스[^,!?]{0,10}(?:종료|중단|변경)/,
  /\baccounts?\b[^!?]{0,30}\b(?:suspen\w*|clos(?:e|ed|ing|ure)|deactivat\w*|delet\w*|terminat\w*|lock(?:ed|out)?|restrict\w*|disabl\w*)\b|\b(?:suspen\w*|clos(?:e|ing|ure)|deactivat\w*|delet\w*|terminat\w*|restrict\w*|disabl\w*)\b[^!?]{0,20}\baccounts?\b|\b(?:discontinu\w*|shutting\s+down|end\s+of\s+(?:service|life|support))\b/i,
  // Security and data incidents.
  /비밀번호|유출|침해|해킹|무단|도용|보안\s*(?:공지|알림|안내|사고|경고|점검|업데이트)|로그인\s*(?:알림|시도|감지)/,
  /\b(?:passwords?|breach\w*|compromised|unauthori[sz]ed|suspicious|phishing|data\s+(?:incident|leak|exposure)|security\s+(?:alert|notice|incident|update|issue)|new\s+(?:sign-?in|login))\b/i,
];
const NEWSLETTER_RE = /newsletter|digest|뉴스레터/i;
/** "[알림]" means "notice". The judge counts it as marketing; it is no proof of an ad. */
const NOTICE_MARKER_RE = /\[알림\]/g;

export function hasAdMarker(subject: string): boolean {
  return AD_MARKER_RE.test(subject);
}

function evidenceOf(mail: TidyMail): TidyEvidence[] {
  return [
    ...(mail.hasListHeader ? (["list_header"] as const) : []),
    ...(mail.labels.includes("CATEGORY_PROMOTIONS") ? (["promotions_label"] as const) : []),
    ...(hasAdMarker(mail.subject) ? (["ad_marker"] as const) : []),
  ];
}

function isPromotion(mail: TidyMail): boolean {
  return isClearMarketing({
    labels: [...mail.labels],
    subject: mail.subject.replace(NOTICE_MARKER_RE, ""),
  });
}

function keepReason(
  mail: TidyMail,
  context: TidyContext,
  evidence: readonly TidyEvidence[],
): KeepReason | null {
  if (mail.labels.includes("SPAM") || mail.labels.includes("TRASH")) return "spam_or_trash";
  if (REPLY_RE.test(mail.subject)) return "reply";
  if (evidence.length === 0) return "no_bulk_evidence";
  if (NOTICE_RES.some((re) => re.test(mail.subject))) return "service_notice";
  if (
    !evidence.includes("ad_marker") &&
    (RECORD_RE.test(mail.subject) || PERSONAL_RES.some((re) => re.test(mail.subject)))
  ) {
    return "record_subject";
  }
  if (!isPromotion(mail)) return "not_marketing";
  if (NEWSLETTER_RE.test(mail.from) || NEWSLETTER_RE.test(mail.subject)) return "newsletter";
  if (context.facts?.kind === "newsletter") return "newsletter";
  if (context.tier !== "SILENT") return "lane";
  if (mail.isStarred) return "starred";
  if (mail.isRead && mail.autoReadAt === null) return "read";
  if (context.raisedSender) return "raised_sender";
  if (context.wroteToSender) return "wrote_to_sender";
  if (mail.repliedAt !== null || context.repliedInThread) return "replied_in_thread";
  if (context.hasAutonomyGrant) return "autonomy_grant";
  if (context.hasFileAttachment) return "file_attachment";
  if (!context.facts) return "no_facts";
  if (context.facts.transaction) return "transaction";
  if (context.facts.asks.length > 0) return "asks";
  return null;
}

export function decidePromotionTidy(mail: TidyMail, context: TidyContext): TidyDecision {
  const evidence = evidenceOf(mail);
  const reason = keepReason(mail, context, evidence);
  if (reason) return { outcome: "keep", reason };
  const bulk = context.facts?.addressedTo === "bulk" || evidence.includes("ad_marker");
  return { outcome: bulk ? "match" : "not_bulk" };
}
