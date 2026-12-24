/**
 * A person's deadline relayed by a tool (flag JUDGE_RELAYED_PUSH, default OFF;
 * docs/judge/lane-standard.md rule P1 with convention C3, baseline cluster
 * "P1: PUSH → QUEUE").
 *
 * A contact form, a marketplace inbox or a document comment sends a person's
 * words from a machine address. The automated-sender floor (poc-judge.ts)
 * demotes every such mail from PUSH to QUEUE, so "I decide tonight, can you
 * confirm by 9pm?" waits with the receipts.
 *
 * This is the one more exception to that floor, next to the account-risk
 * alert: when the model already scored the mail PUSH, the mail visibly relays
 * a person's message AND that text names a deadline today, tonight or tomorrow
 * morning, the floor is not applied. Nothing here promotes a mail the model
 * did not score PUSH; a relayed message without a close deadline stays in
 * QUEUE (standard Q3).
 */

import { dynamicFlag } from "../ops/feature-flags.js";

export const JUDGE_RELAYED_PUSH_FLAG = "JUDGE_RELAYED_PUSH";

/** Default OFF. Read per call. */
export function isJudgeRelayedPushEnabled(): boolean {
  return dynamicFlag(process.env, JUDGE_RELAYED_PUSH_FLAG);
}

/** The tool says a person wrote: a message, a comment, a mention, an inquiry. */
const RELAY_RE =
  /\b(?:(?:sent|left|wrote) you a (?:new )?(?:direct )?(?:message|note|comment)|new (?:direct )?message from|you have a new (?:message|inquiry|enquiry)|mentioned you|(?:commented|replied) (?:on|to|in)|left a comment|assigned (?:you|to you)|new (?:form )?(?:submission|inquiry|enquiry|response)|contact form|message:|inquiry:)|문의 ?내용|문의가 (?:접수|도착|등록)|새 (?:문의|메시지|쪽지|댓글)|메시지를 (?:보냈|남겼)|댓글을 (?:남겼|달았)|님이 (?:회원님을 )?(?:멘션|언급)|문의 양식|留言内容|买家留言|新(?:的)?(?:私信|留言|消息|咨询|评论)|给你发来|给您发来|提到了你|提到了您|@了你|@了您|评论了|咨询内容/i;

/**
 * A deadline inside roughly a day, as written: today, tonight, by a clock
 * time, within N hours, tomorrow morning. Dates further out never match.
 */
const CLOSE_DEADLINE_RE =
  /\b(?:by|before|until) (?:\d{1,2}(?::\d{2})? ?(?:am|pm)|noon|midnight|eod|end of (?:the )?day|close of business|cob|tonight|today|tomorrow morning)\b|\b(?:today|tonight|this (?:morning|afternoon|evening))\b[^.\n]{0,80}\b(?:by|before|deadline|decid|confirm|need|sign|send|reply|answer)|\b(?:deciding|decide|deadline is|due) (?:today|tonight)\b|\bwithin (?:the next )?(?:\d|1\d|2[0-4]|an|one|two|three|a few) hours?\b|\b(?:asap|as soon as possible) today\b|오늘 ?(?:중|안|까지|밤|저녁|오후|오전|\d{1,2}시)|금일 ?(?:중|까지|\d{1,2}시)|내일 ?(?:오전|아침)(?: ?\d{1,2}시)?(?: ?까지| ?중| ?전)|\d{1,2}시간 ?(?:안|이내|내)|今天(?:之内|以内|内|下班前|中午前|晚上|下午|上午)?[^。\n]{0,12}(?:之前|前|截止|回复|确认|答复)|今晚[^。\n]{0,12}(?:之前|前|决定|回复|确认|答复)|明天(?:上午|早上|一早)[^。\n]{0,12}(?:之前|前|回复|确认|答复)|\d{1,2} ?(?:个)?小时(?:之内|以内|内)/i;

export interface RelayedMail {
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
  senderAuthenticated?: boolean | null;
}

export function relaysAPersonsMessage(email: RelayedMail): boolean {
  return RELAY_RE.test(textOf(email));
}

export function namesACloseDeadline(email: RelayedMail): boolean {
  return CLOSE_DEADLINE_RE.test(textOf(email));
}

/**
 * May a tool-relayed mail the model scored PUSH keep it despite the automated
 * sender? Only from a sender the user already deals with, and never when the
 * mail failed authentication (a forged "new message" notice is a classic lure).
 */
export function mayInterruptAsRelayedDeadline(email: RelayedMail, knownSender: boolean): boolean {
  if (!knownSender || email.senderAuthenticated === false) return false;
  return relaysAPersonsMessage(email) && namesACloseDeadline(email);
}

function textOf(email: RelayedMail): string {
  return `${email.subject ?? ""}\n${(email.body || email.snippet || "").slice(0, 2000)}`;
}
