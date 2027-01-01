/** Whether money in a mail is the user's to pay, leaves by itself, or was paid: read by rules. */

import { plainWords } from "./own-words.js";

/** Situations, and the finding "pay", in which the user has to pay something. */
export const TO_PAY = new Set(["pay", "s60", "s34", "s35", "s36", "s37", "s39", "s41"]);

/** Money that leaves by itself: nobody has to pay it. */
const BY_ITSELF =
  /자동\s?(?:이체|결제|납부|출금|청구|갱신|충전)|(?:출금|인출|이체|결제)(?:될|됩니다|돼요|\s?(?:예정|일|계좌|카드))|\bauto(?:matic(?:ally)?|-?pay|-?renew\w*)\b|\b(?:direct debit|(?:will|going to) be (?:charged|debited|taken|deducted|collected|withdrawn|billed)|we(?:(?:'|’)ll| will) (?:charge|debit|take|collect))\b|自动|自動|扣款|扣费|扣費|代扣/iu;
/** The user is the one who pays, by a day or else. */
const TO_BE_PAID =
  /(?:까지|기한|마감)[^.!?\n]{0,30}(?:결제|입금|납부|송금|이체)(?:해|하)|(?:결제|입금|납부|송금)(?:해\s?주|하셔야|하시면|되지\s?않|하지\s?않)|납부\s?기한|미납|\b(?:payment (?:is )?due|amount due|due (?:date|by|on|upon)|please (?:pay|remit)|pay (?:online|by(?! (?:direct|auto|card))|before|at|within|now|via)|(?:unless|until) (?:you pay|paid|payment))\b|[请請](?:于|於|在)?[^。！？\n]{0,20}(?:缴|繳|付款|支付|汇款|匯款|转账|轉帳)|(?:缴费|繳費|付款|缴纳|繳納)(?:期限|截止)|逾期/iu;

/** They say themselves that they take it: a day beside it is when, not a demand. */
const TAKEN =
  /출금(?:될|됩니다|\s?예정)|자동\s?이체(?:될|됩니다|\s?예정)|\bwe(?:(?:'|’)ll| will) (?:charge|debit|take|collect)\b|\b(?:will|going to) be (?:charged|debited|taken|deducted|collected|withdrawn)\b|自动扣款|自動扣款|将[^。\n]{0,30}扣(?:款|除|费)/iu;
const OVERDUE =
  /미납|연체|\b(?:overdue|unless|failed|declined|insufficient)\b|逾期|欠费|欠費|失败|失敗/iu;

/** A payment that was made, in the words of either side. */
const PAID_WORDS =
  /(?:입금|송금|이체|결제|납부)(?:했|하였|완료|드렸)|보냈(?:습니다|어요)|\b(?:paid|transferred|sent the money|payment (?:went|is) (?:out|through|made))\b|已(?:经|經)?(?:付|转|轉|汇|匯|缴|繳)|(?:付|转|轉|汇|匯|缴|繳)(?:款)?了|(?:입금|결제|납부)[^.!?\n]{0,6}확인|\bpayment (?:has been |was )?received\b|\breceived your payment\b|收到[^。\n]{0,8}款/iu;
export const paidIn = (text: string): boolean => PAID_WORDS.test(plainWords(text));

/** The matter is money the user has to pay, by its situation or by its last mail. */
export const owesMoney = (reason: string, lastMail: string): boolean =>
  TO_PAY.has(reason) || (TO_BE_PAID.test(lastMail) && !TAKEN.test(lastMail));

export const leavesByItself = (text: string): boolean =>
  BY_ITSELF.test(text) && (TAKEN.test(text) ? !OVERDUE.test(text) : !TO_BE_PAID.test(text));
