/**
 * The INFO signal, second version (flag JUDGE_INFO_V2, default OFF;
 * docs/judge/lane-standard.md rules I1–I4, I6 and Q5, baseline cluster
 * "INFO → QUEUE" and its mirror "Q5: QUEUE → INFO").
 *
 * The first signal (keyword-policy.ts detectTransactionalNotice) reads only the
 * sender address, from a short list of English roles (no-reply@,
 * notifications@, order@…). Two things follow:
 *  - a receipt from billing@ or receipts@ and a notice from service@ are not
 *    INFO, so the judge finds 40% of the benchmark's INFO mail;
 *  - an unpaid invoice, a failed delivery or a failed production deploy from
 *    noreply@ IS filed as INFO whenever the model scores it calm, although the
 *    user has to act (standard Q5).
 *
 * This one keeps the first and changes both, deterministically:
 *  1. more machine roles in the sender's local part;
 *  2. a veto: mail that says the user must act (pay, verify, renew, fix a
 *     delivery, a production failure…) or that relays a person's message
 *     (standard Q3) is never filed, whatever the sender.
 * Booking roles (booking@, appointments@) are left out on purpose: a venue's
 * cancellation is MEETING (M2), and JUDGE_SCHEDULING_V2 owns that mail.
 * Bulk mail (List-Unsubscribe) stays out, as before: headers cannot tell a
 * newsletter from a promotion.
 */

import { boundedFromValue, extractEmailAddress } from "../mail/email-address.js";
import { dynamicFlag } from "../ops/feature-flags.js";
import { detectTransactionalNotice } from "./keyword-policy.js";

export const JUDGE_INFO_V2_FLAG = "JUDGE_INFO_V2";

/** Default OFF. Read per call. */
export function isJudgeInfoV2Enabled(): boolean {
  return dynamicFlag(process.env, JUDGE_INFO_V2_FLAG);
}

/**
 * A machine role as the whole local part or one of its `.`/`_`/`-`/`+`
 * separated tokens: billing@, e-receipts@, account_service@, cs-notice@.
 * Role words only, never a word a person's name can be.
 */
const MACHINE_ROLE_RE =
  /(?:^|[._+-])(?:billing|receipts?|invoices?|statements?|payments?|service|notices?|alerts?|reports?|system|welcome|changelog|newsletter|digest|updates?|notifications?|mailer|jobalerts?)(?:[._+-][^@]*)?@/i;

export interface InfoMail {
  from?: string | null;
  hasListUnsubscribe?: boolean | null;
}

export function hasMachineRole(from: string): boolean {
  return MACHINE_ROLE_RE.test(boundedFromValue(extractEmailAddress(from)));
}

/**
 * The mail says the user has to do something to avoid a loss or to finish
 * something (standard Q5). Wording, in English, Korean and Chinese.
 */
const NEEDS_ACTION_RE =
  /\b(?:(?<!no )(?<!no further )action (?:required|needed)|payment (?:failed|declined|unsuccessful|is (?:due|overdue|past due))|(?:could not|couldn'?t|unable to|failed to) (?:charge|process|renew|deliver|bill)|(?:card|payment method) (?:is |will be )?(?:expiring|about to expire|expired|declined)|update your (?:card|payment|billing)|(?:invoice|bill|balance|amount)\b[^.\n]{0,60}\b(?:is due|due on|due by|overdue|unpaid|outstanding)|pay(?:ment)? (?:by|before|within)|will be (?:suspended|cancell?ed|deleted|closed|deactivated|returned)|(?:domain|certificate|plan|subscription|card)\b[^.\n]{0,40}\b(?:expires?|expiring) (?:on|in|soon)|verify your (?:email|identity|address|account)|confirm your (?:identity|address|account)|(?:sent you a|new) (?:direct )?message from|delivery (?:failed|attempt|exception|could not)|undeliverable|could not be delivered|delivery status notification \(failure\)|customs (?:fee|duty|charge)|storage (?:is )?(?:almost )?full|failed production|production (?:deployment|deploy|build) failed|is down\b|incident (?:opened|ongoing|in progress)|vulnerab(?:le|ility)|security advisory)|결제(?:가|에)? ?실패|자동결제 실패|미납|연체|납부(?: 기한|해 주|하셔야|하지 않으)|입금(?: 요청|해 주|기한)|만료(?: 예정|될 예정)|(?:카드|결제수단)[^.\n]{0,10}만료|정지 예정|휴면 ?전환|삭제될 예정|해지될 예정|반송|배송(?:이)? ?(?:보류|불가|실패)|주소(?:가)? ?(?:불명|불명확|확인)|통관|관부가세|이메일 인증(?:을)? ?(?:완료|해)|장애 발생|취약점|扣款失败|支付失败|续费失败|欠费|已逾期|逾期未|未支付|待缴纳|请(?:尽快|及时)?(?:缴纳|支付|续费|补充地址)|即将到期|将于[^。\n]{0,12}到期|到期提醒|无法派送|派送失败|地址不详|清关费|关税|容量已(?:满|使用)|停机|故障|漏洞|私信|买家留言|留言内容|문의가 (?:도착|접수)|새 (?:쪽지|문의)/i;

export function saysUserMustAct(email: {
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
}): boolean {
  const text = `${email.subject ?? ""}\n${(email.body || email.snippet || "").slice(0, 1500)}`;
  return NEEDS_ACTION_RE.test(text);
}

export interface InfoSignalMail extends InfoMail {
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
}

/** The v2 `transactional` signal under JUDGE_INFO_V2. */
export function infoSignal(email: InfoSignalMail): boolean {
  if (email.hasListUnsubscribe === true) return false;
  if (!detectTransactionalNotice(email) && !hasMachineRole(email.from ?? "")) return false;
  return !saysUserMustAct(email);
}
