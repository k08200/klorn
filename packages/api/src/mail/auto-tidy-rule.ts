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
  | "asks";

/**
 * `would_move`: every condition holds. `no_facts` and `not_bulk`: everything
 * else held and only that check kept the mail; the shadow records them apart, so
 * the check itself can be judged from real mail.
 */
export type TidyOutcome = "would_move" | "no_facts" | "not_bulk";

export type TidyDecision =
  | { outcome: "keep"; reason: KeepReason }
  | { outcome: TidyOutcome; evidence: TidyEvidence[]; autoRead: boolean };

/**
 * The label Korean law requires at the start of a commercial mail's subject. At
 * the start only: "Re: (광고)" and "Fwd: (광고)" come from a person.
 */
const AD_MARKER_RE = /^\s*(?:\(광고\)|\[광고\])/;
const REPLY_RE = /^\s*(?:re|답장|회신|回复|答复)\s*(?:\[\d+\])?\s*[:：]/i;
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
  if (context.facts?.transaction) return "transaction";
  if (context.facts && context.facts.asks.length > 0) return "asks";
  return null;
}

export function decidePromotionTidy(mail: TidyMail, context: TidyContext): TidyDecision {
  const evidence = evidenceOf(mail);
  const reason = keepReason(mail, context, evidence);
  if (reason) return { outcome: "keep", reason };
  const matched = { evidence, autoRead: mail.isRead };
  if (!context.facts) return { outcome: "no_facts", ...matched };
  if (context.facts.addressedTo !== "bulk") return { outcome: "not_bulk", ...matched };
  return { outcome: "would_move", ...matched };
}
