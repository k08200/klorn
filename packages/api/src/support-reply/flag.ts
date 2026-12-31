/**
 * Two switches, both OFF by default (repo doctrine), read per call, cohort-capable like the rest:
 *
 *   SUPPORT_REPLY       the feature: a mail of a support desk is read, the owner is told, and a
 *                       reply that can be written lies ready on Approvals. Nothing is sent alone.
 *   SUPPORT_REPLY_SEND  on top of it: the five kinds that passed the benchmark leave without the
 *                       owner, where every guard and consent for unattended mail allows it.
 *
 * Open means open for every account; each one can switch it off for itself
 * (AutomationConfig.supportReplies, default true, settings.ts). While SUPPORT_REPLY is off
 * nothing here runs: no query, no model, no screen.
 */

import { replyLedgerKeys, supportReplyKey } from "../agentcore/auto-reply-ledger-keys.js";
import { featureOpenTo } from "../config.js";

export const SUPPORT_REPLY_FLAG = "SUPPORT_REPLY";
export const SUPPORT_REPLY_SEND_FLAG = "SUPPORT_REPLY_SEND";
export const SUPPORT_REPLY_FLAGS = [SUPPORT_REPLY_FLAG] as const;
export const SUPPORT_REPLY_SEND_FLAGS = [SUPPORT_REPLY_FLAG, SUPPORT_REPLY_SEND_FLAG] as const;

export function supportReplyOpenTo(userId: string): boolean {
  return featureOpenTo(userId, SUPPORT_REPLY_FLAGS);
}

/** Sending alone needs both: the second switch by itself does nothing. */
export function supportReplySendOpenTo(userId: string): boolean {
  return featureOpenTo(userId, SUPPORT_REPLY_SEND_FLAGS);
}

/**
 * Every ledger key that says "no unattended reply to this mail": answered already, or, while the
 * feature is open to the user, taken here. Auto mode and the EmailRule replies ask with these.
 */
export function takenKeys(userId: string, gmailId: string): string[] {
  const answered = replyLedgerKeys(gmailId);
  return supportReplyOpenTo(userId) ? [...answered, supportReplyKey(gmailId)] : answered;
}
