/**
 * Account-risk alerts from a service the user knows (flag JUDGE_RISK_PUSH,
 * default OFF; docs/judge/lane-standard.md rule P3, baseline cluster
 * "P3: PUSH → QUEUE").
 *
 * The automated-sender floor (poc-judge.ts) demotes every PUSH from a machine
 * address to QUEUE. It was built for CI failures the model over-scores, but it
 * also catches the one kind of machine mail that should interrupt: the bank
 * that blocked a card charge, the service that stopped a sign-in or paused a
 * transfer and wants the user to confirm. On the lane benchmark 26 such mails
 * were demoted in every run.
 *
 * With the flag on, the floor lets a PUSH through when all of these hold:
 *  - the model already scored the mail urgent (the floor only sees PUSH);
 *  - the mail says the service itself blocked, held, locked or flagged
 *    something (the vocabulary below), not merely that something happened;
 *  - the recipient has a history with this sender address;
 *  - the From did not fail DMARC.
 * Payment failures are left to the floor: whether service stops within 24
 * hours cannot be read from keywords.
 *
 * Pure. English, Korean and Chinese.
 */

import { dynamicFlag } from "../ops/feature-flags.js";

export const JUDGE_RISK_PUSH_FLAG = "JUDGE_RISK_PUSH";

/** Default OFF. Read per call. */
export function isJudgeRiskPushEnabled(): boolean {
  return dynamicFlag(process.env, JUDGE_RISK_PUSH_FLAG);
}

/** The service judged an event and acted on it: blocked, held, locked, flagged. */
const SERVICE_ACTED_RE =
  /\b(?:we(?:'ve| have)? (?:blocked|paused|stopped|locked|suspended|frozen|held|declined|flagged|detected)|(?:has|have) been (?:blocked|locked|suspended|frozen|paused|restricted|disabled|placed on hold|put on hold)|(?:was|were|is|are) (?:blocked|locked|frozen|on hold|temporarily (?:locked|limited|restricted))|(?:sign[- ]?in|login|log-in|transaction|payment|transfer|withdrawal|charge|payout)s? (?:attempt )?(?:was |were |has been |is )?(?:blocked|declined|paused|held|flagged|on hold)|unusual (?:sign[- ]?in|activity|transaction)|suspicious (?:sign[- ]?in|activity|transaction|login|attempt)|unauthori[sz]ed|fraud(?:ulent)?\b)|차단(?:되었|됐|했|하였)|보류(?:되었|됐|했|하였| 안내)|보호 ?조치|잠금(?: 처리)?(?:되었|됐)|잠겼|이상 ?거래|부정 ?사용|의심(?:스러운|되는) (?:로그인|거래|접속|결제)|(?:출금|이체|송금|결제) (?:요청 )?(?:이 |가 )?(?:보류|차단|정지|제한)|拦截|已冻结|冻结您|已暂停|暂停了|被锁定|已锁定|异常(?:登录|交易|风险|操作)|可疑(?:交易|登录|操作)|风险交易|盗刷/i;

/** The mail wants the user to confirm, verify or secure. */
const ASKS_TO_ACT_RE =
  /\b(?:confirm|verify|review|secure|check|unlock|approve|was (?:this|it) you|it'?s you|contact us|call us|reset your password)\b|본인 ?확인|확인(?:해|이 필요|을 요청|바랍니다|하시기 바랍니다|해 주세요|해주세요)|해제|재설정|인증|고객센터|核实|核對|确认|確認|验证|解冻|解除|修改密码|联系客服/i;

export interface RiskAlertMail {
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
  senderAuthenticated?: boolean | null;
}

/** The mail reads as a service acting on a risk and asking the user to confirm. */
export function readsAsAccountRiskAlert(email: RiskAlertMail): boolean {
  const text = `${email.subject ?? ""}\n${(email.body || email.snippet || "").slice(0, 1500)}`;
  return SERVICE_ACTED_RE.test(text) && ASKS_TO_ACT_RE.test(text);
}

/**
 * May this machine-sent mail keep the PUSH the model scored? Only a known
 * sender whose From did not fail authentication, saying it acted on a risk.
 */
export function mayInterruptAsRiskAlert(email: RiskAlertMail, knownSender: boolean): boolean {
  if (!knownSender || email.senderAuthenticated === false) return false;
  return readsAsAccountRiskAlert(email);
}
