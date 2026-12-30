/**
 * What code reads in a customer's Chinese mail, simplified or traditional: when
 * a quote is wanted, and an answer asked for by a stated time. The English and
 * Korean reader is customer-reply-deadline.ts.
 *
 * Whether a mail asks for a quote at all is left to the model read
 * (quote-request-model-read.ts). Word rules for it were built and measured
 * here: on 240 unseen mails they found 52 of 100 requests and listed 16 of 140
 * others, where the model found 92 to 94 and listed none.
 */

import { findDueSpans, resolveDueText } from "../pim/commitment-due.js";
import type { CustomerRequest } from "./customer-reply-deadline.js";

/** An earlier mail quoted below: a ">" line, a header of it, or a separator. */
const QUOTED_BELOW =
  /^(?:\s*>|\s*-{2,}\s*(?:原始邮件|原始郵件|转发的?邮件|轉寄的?郵件|Original Message|Forwarded message)|\s*(?:发件人|發件人|寄件者|寄件人|发送时间|From)\s*[:：]|.{0,120}(?:写道|寫道|wrote)\s*[:：]\s*$)/im;
const MAX_CHARS = 16_000;
const MAX_REASON_CHARS = 240;

const ANSWER =
  "(?:回[复覆復](?!正常)|答[复覆復]|回[信函我]|回.{0,3}[邮郵]件|告[诉訴]我|告知|[让讓]我(?:[们們])?知道|[准準][话話]|[说說]一?[声聲]|跟我(?:[们們])?[说說]|[确確][认認]|[给給].{0,6}(?:[回答][复覆復]|回[个個]?[音话話]|[个個]?信)|覆我|[话話]我知|反[馈饋]|回一?[句声聲个個]|[给給]我[个個]?[话話]|[报報][^价價，。]{1,6}[给給]我)";
const ANSWER_ASK = new RegExp(ANSWER, "u");
const NO_ANSWER_ASKED = new RegExp(
  `(?:[跟和同][您你][说說]一?[声聲])|回[复覆復][给給]?[您你]|[确確][认認][单單書书函]|(?:[无無毋]需|不用|不必|[别別]).{0,6}${ANSWER}|我(?:[们們]|司|方)?.{0,12}(?:前|[内內]).{0,6}(?:回[复覆復]|答[复覆復]|告[诉訴]您|[给給]您)|我(?:[们們])?[给給][您你]|(?:房[东東]|老[板闆]|客[户戶]|他[们們]?|她[们們]?).{0,4}[请請让讓要]|我(?:[们們]|司)?(?:[会會]|[将將]).{0,20}${ANSWER}`,
  "u",
);

/** The word that makes the time before it a deadline. */
const DEADLINE_AFTER =
  /^\s*(?:[（(][^()（）]{1,8}[)）])?\s*(?:(?:之|以)?前(?![台臺后後往面])|(?:之|以)?[内內]|截止)/u;
const DEADLINE_BEFORE =
  /(?:截止[到至于於]?|最[晚迟遲]|不[晚迟遲]于|不[晚迟遲]於|(?:不要?|[别別])(?:超[过過]|[晚迟遲][于於])|截止(?:日期|[时時][间間])?[为為是:：])\s*$/u;
/** "明天给我个报价": the day stands right before the handing over. */
const HANDED_THEN =
  /^\s*(?:就|能|可以)?(?:把.{1,10}[报報发發][给給]?|[给給]我|回[复覆復我]|[报報][给給价價]|告[诉訴]我)/u;

interface Deadline {
  phrase: string;
  dueAt: Date | null;
}

/** The deadlines a sentence states; `dueAt` null for one that is not a single instant. */
function deadlinesOf(sentence: string, referenceDate: Date, timeZone: string): Deadline[] {
  return findDueSpans(sentence)
    .filter(({ phrase, start, end }) => {
      const after = sentence.slice(end);
      return (
        /[内內前]$/u.test(phrase) ||
        DEADLINE_AFTER.test(after) ||
        DEADLINE_BEFORE.test(sentence.slice(0, start)) ||
        HANDED_THEN.test(after)
      );
    })
    .map(({ phrase }) => {
      const read = resolveDueText(phrase, { referenceDate, timeZone });
      return { phrase, dueAt: read.status === "resolved" ? read.dueAt : null };
    });
}

/** The one instant all of them name, or null. */
function settled(deadlines: readonly Deadline[]): { deadline: string; dueAt: Date } | null {
  const [first] = deadlines;
  if (!first?.dueAt) return null;
  const at = first.dueAt.getTime();
  if (deadlines.some(({ dueAt }) => dueAt?.getTime() !== at)) return null;
  return { deadline: first.phrase, dueAt: first.dueAt };
}

function sentencesOf(text: string): string[] {
  const own = text.slice(0, MAX_CHARS).split(QUOTED_BELOW, 1)[0] ?? "";
  return own
    .split(/\r?\n|(?<=[。！？!?；;])/u)
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter((sentence) => /\p{Script=Han}/u.test(sentence));
}

/** The sentence hands a price, or the thing just asked for, to the sender. */
const HANDS_QUOTE =
  /[报報估][价價个個给給一过過]|[价價][格钱錢]?|[费費]用|[给給](?:我|到|[个個])|[发發][给給]?我|[提][供交]|[寄送][达達回]|[数數]字|方案/u;
/** Its date is for something else: paying, signing, the job itself. */
const OTHER_DUTY =
  /付款|支付|[汇匯]款|[签簽][字约約回]|[盖蓋]章|上[传傳]|[报報]名|完工|交[货貨付]|送[货貨]到|能不能[来來]|有[没沒]有[空档檔]/u;

const clausesOf = (sentence: string) => sentence.split(/[，,；;]/u);
/** "明天之内回我": says when and nothing else, so it is about what was just asked. */
const JUST_WHEN = /(?:回|告[诉訴])我[一下吧哈呀哦喔。.！!~～\s]*$/u;
const handsQuote = (clause: string) =>
  (HANDS_QUOTE.test(clause) || JUST_WHEN.test(clause)) && !OTHER_DUTY.test(clause);

/**
 * When the quote is wanted, in a mail known to ask for one; null when it does
 * not say, or not as one instant. `asking`: the sentence the ask was read from.
 * A date beside the ask counts first, then one in a sentence that hands
 * something to the sender ("周五前给我就行").
 */
export function chineseQuoteDeadline(
  text: string,
  asking: string,
  referenceDate: Date,
  timeZone: string,
): { deadline: string; dueAt: Date; reason: string } | null {
  const read = (part: string) => deadlinesOf(part, referenceDate, timeZone);
  const sentences = sentencesOf(text);
  const near = sentences.filter((s) => asking.includes(s) || s.includes(asking));
  const handing = sentences.filter((s) => clausesOf(s).some(handsQuote));
  for (const group of [near, handing]) {
    for (const reason of group) {
      const own = clausesOf(reason).filter(handsQuote).flatMap(read);
      const all = own.length > 0 ? own : read(reason);
      if (all.length === 0) continue;
      const due = settled(all);
      return due && { ...due, reason: reason.slice(0, MAX_REASON_CHARS) };
    }
  }
  return null;
}

/** An answer or a confirmation asked for by a readable time, or null. */
export function chineseReplyDeadline(
  text: string,
  referenceDate: Date,
  timeZone: string,
): CustomerRequest | null {
  for (const sentence of sentencesOf(text)) {
    if (!ANSWER_ASK.test(sentence) || NO_ANSWER_ASKED.test(sentence)) continue;
    const due = settled(deadlinesOf(sentence, referenceDate, timeZone));
    if (!due) continue;
    const reason = sentence.slice(0, MAX_REASON_CHARS);
    return { kind: "dated", due: { ...due, reason, quote: false } };
  }
  return null;
}
