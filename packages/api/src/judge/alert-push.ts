/**
 * Which machine-sent mail may ring (flag JUDGE_ALERT_PUSH, default OFF, cohort
 * capable; docs/judge/lane-standard.md rule P3).
 *
 * The automated-sender floor (poc-judge.ts) holds every PUSH from a no-reply@ or
 * notifications@ address in QUEUE. It was built for deploy failures the model
 * over-scores, but it also holds the two kinds of machine mail that should
 * interrupt: a service that blocked, held or locked something and asks the user
 * to confirm, and a failed payment with the service stopped.
 *
 * With the flag on, a PUSH the model scored stands when ALL of these hold:
 *  - the mail says one of those two things (the wording below);
 *  - the mail server proved the sender: DMARC passed. A name or an address can
 *    be faked, so "not known" is not enough. A mailbox that reports no check
 *    (Naver and other IMAP) therefore gets no exception;
 *  - the user already has proven mail from this exact address, over time
 *    (judge-context.ts fetchProvenSender): a look-alike domain passes DMARC for
 *    itself, but has no history.
 * It never raises a mail the model did not score urgent, and a spam label or CI
 * noise still wins. Whether a payment failure is urgent stays the model's to
 * say: "retried in five days" is not, and is not scored so.
 *
 * Pure. English, Korean and Chinese.
 */

import { featureOpenTo, flagMode } from "../config.js";
import { dynamicFlag } from "../ops/feature-flags.js";
import { asksToCall, type LinkHosts, wantsSecretByReply } from "./v3/mail-links.js";

export const JUDGE_ALERT_PUSH_FLAG = "JUDGE_ALERT_PUSH";

/** Default OFF. A call with no user (eval, scripts) is open only when it is on for everyone. */
export function isJudgeAlertPushOpenTo(userId?: string | null): boolean {
  const mode = flagMode(JUDGE_ALERT_PUSH_FLAG);
  if (mode === "on") return true;
  return mode === "cohort" && !!userId && featureOpenTo(userId, [JUDGE_ALERT_PUSH_FLAG]);
}

/** The service judged an event and acted on it: blocked, held, locked, flagged. */
const SERVICE_ACTED_RE =
  /\b(?:we(?:'ve| have)? (?:blocked|paused|stopped|locked|suspended|frozen|held|declined|flagged|detected)|(?:has|have) been (?:blocked|locked|suspended|frozen|paused|restricted|disabled|placed on hold|put on hold)|(?:was|were|is|are) (?:blocked|locked|frozen|on hold|temporarily (?:locked|limited|restricted))|(?:sign[- ]?in|login|log-in|transaction|payment|transfer|withdrawal|charge|payout)s? (?:attempt )?(?:was |were |has been |is )?(?:blocked|declined|paused|held|flagged|on hold)|unusual (?:sign[- ]?in|activity|transaction)|suspicious (?:sign[- ]?in|activity|transaction|login|attempt)|unauthori[sz]ed|fraud(?:ulent)?\b)|차단(?:되었|됐|했|하였)|보류(?:되었|됐|했|하였| 안내)|보호 ?조치|잠금(?: 처리)?(?:되었|됐)|잠겼|이상 ?거래|부정 ?사용|의심(?:스러운|되는) (?:로그인|거래|접속|결제)|(?:출금|이체|송금|결제) (?:요청 )?(?:이 |가 )?(?:보류|차단|정지|제한)|拦截|已冻结|冻结您|已暂停|暂停了|被锁定|已锁定|异常(?:登录|交易|风险|操作)|可疑(?:交易|登录|操作)|风险交易|盗刷/i;

/** The mail wants the user to confirm, verify or secure. */
const ASKS_TO_ACT_RE =
  /\b(?:confirm|verify|review|secure|check|unlock|approve|was (?:this|it) you|it'?s you|contact us|call us|reset your password)\b|본인 ?확인|확인(?:해|이 필요|을 요청|바랍니다|하시기 바랍니다|해 주세요|해주세요)|해제|재설정|인증|고객센터|核实|核對|确认|確認|验证|解冻|解除|修改密码|联系客服/i;

/** A charge for something the user pays for did not go through. */
const PAYMENT_FAILED_RE =
  /\b(?:payment|charge|card|renewal|billing|invoice)\b[^.!?\n]{0,60}\b(?:fail(?:ed|ure)?|declined|unsuccessful|did(?: not|n'?t) go through|could(?: not|n'?t) be (?:processed|charged|completed)|not (?:be )?(?:processed|completed))\b|\b(?:couldn'?t|could not|unable to|failed to) (?:process|charge|collect|renew|take)\b|(?:결제|자동결제|정기결제|자동이체|납부|승인)[^.!?\n]{0,20}(?:실패|미승인|거절|완료되지|되지 않|처리되지|이루어지지)|(?:扣款|扣费|支付|付款|续费|扣費|續費)[^。！？\n]{0,12}(?:失败|失敗|未成功|未完成|被拒)/i;
/** And the service has stopped, or is about to. */
const SERVICE_STOPPED_RE =
  /\b(?:suspend(?:ed)?|paused|disabled|unavailable|offline|shut ?(?:down|off)|deactivated|stopped|cut off|locked|lost access|no longer (?:available|active|work))\b|(?:정지|중단|중지|제한|차단|종료|잠금|(?:이용|사용|접속|로그인|발송)[이가]? ?(?:불가|안 되)|(?:이용|사용|접속|발송|전송)(?:하실|할) 수 없|멈췄|멈춘|꺼(?:졌|진|지고|집|질)|[할될쓸볼] 수 없)|(?:停机|停機|暂停|暫停|停止|停用|关停|關停|冻结|凍結|无法访问|無法訪問|不可用)/i;

export interface AlertMail {
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
  senderAuthenticated?: boolean | null;
  linkHosts?: LinkHosts;
}

const textOf = (email: AlertMail) =>
  `${email.subject ?? ""}\n${(email.body || email.snippet || "").slice(0, 1500)}`;

/** The mail reads as a service acting on a risk and asking the user to confirm. */
export function readsAsRiskAlert(email: AlertMail): boolean {
  const text = textOf(email);
  return SERVICE_ACTED_RE.test(text) && ASKS_TO_ACT_RE.test(text);
}

/** The mail reads as a failed payment that stops a service. */
export function readsAsStoppedPayment(email: AlertMail): boolean {
  const text = textOf(email);
  return PAYMENT_FAILED_RE.test(text) && SERVICE_STOPPED_RE.test(text);
}

/** May this machine-sent mail keep the PUSH the model scored? */
export function mayRingAsAlert(email: AlertMail, provenSender: boolean): boolean {
  if (!provenSender || email.senderAuthenticated !== true) return false;
  return readsAsRiskAlert(email) || readsAsStoppedPayment(email);
}

/** Default OFF; what it does: poc-judge.ts applyPhishingFloor. Read per call. */
export const JUDGE_PHISHING_FLOOR_FLAG = "JUDGE_PHISHING_FLOOR";

export function isJudgePhishingFloorEnabled(): boolean {
  return dynamicFlag(process.env, JUDGE_PHISHING_FLOOR_FLAG);
}

/** "Pay to our new account": what a taken-over mailbox asks, with no foreign link in it. */
const NEW_ACCOUNT_RE =
  /\b(?:new|changed|updated|different) (?:bank )?(?:account|details|iban)\b|(?:새|새로운|변경된|변경 ?|바뀐|아래) ?계좌(?:로|번호|에)|(?:新的?|变更后的?|變更後的?|以下)(?:银行|銀行|收款)?(?:账户|账号|賬戶|帳戶|帳號)/i;

/**
 * Mail the phishing check (JUDGE_PHISHING_FLOOR) need not ask about: a bank that
 * stopped a transfer and asks "was this you?" reads like phishing to a model. It
 * is left alone only when nothing in it can harm: the sender is proven, every
 * link leads to the sender's own domain, and it asks for no password or code by
 * reply, names no number to call (a genuine service passes on what a stranger
 * wrote into an invoice) and no new account to pay to. Mail from a contact whose
 * mailbox was taken over fails one of these; so does one with no link at all, or
 * whose HTML was not read. All of those are still asked about.
 */
export function vouchedAgainstPhishing(email: AlertMail, provenSender: boolean): boolean {
  if (!provenSender || email.senderAuthenticated !== true || email.linkHosts !== "own")
    return false;
  const text = `${email.subject ?? ""}\n${email.body || email.snippet || ""}`;
  return !wantsSecretByReply(text) && !asksToCall(text) && !NEW_ACCOUNT_RE.test(text);
}
