/**
 * Which machine-sent mail may ring (flag JUDGE_ALERT_PUSH, default OFF, cohort
 * capable; docs/judge/lane-standard.md rule P3).
 *
 * The automated-sender floor (poc-judge.ts) holds every PUSH from a no-reply@ or
 * notifications@ address in QUEUE. It was built for deploy failures the model
 * over-scores, but it also holds the machine mail that should interrupt: a
 * service that blocked or held something and needs the user, and a failed
 * payment with the service stopped.
 *
 * With the flag on, a PUSH the model scored stands when ALL of these hold:
 *  - the mail server proved the sender: DMARC passed. A name or an address can
 *    be faked, so "not known" is not enough. A mailbox that reports no check
 *    (Naver and other IMAP) therefore gets no exception;
 *  - the user already has proven mail from this exact address, over time
 *    (judge-context.ts fetchProvenSender): a look-alike domain passes DMARC for
 *    itself, but has no history;
 *  - one short question to the judge's model says that something is held or
 *    stopped and waits for the user: policy v3's own alert question
 *    (v3/alert-refine.ts). No answer, or not sure, and the mail stays in QUEUE.
 * Only a held mail is asked about, about one a day in a busy mailbox. Word rules
 * for the last point were built first and dropped: on 10 unseen alerts they let
 * 2 ring.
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

export interface AlertMail {
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
  senderAuthenticated?: boolean | null;
  linkHosts?: LinkHosts;
}

/** Whether the held mail's sender is proven, so that it is worth asking what it says. */
export function mayAskToRing(email: AlertMail, provenSender: boolean): boolean {
  return provenSender && email.senderAuthenticated === true;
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
