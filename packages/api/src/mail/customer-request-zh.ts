/**
 * What a customer's Chinese mail asks for, simplified or traditional: a quote,
 * or an answer by a stated time. The English and Korean reader is
 * customer-reply-deadline.ts; this one returns the same CustomerRequest.
 *
 * Chinese marks who hands what to whom with word order and a few short words
 * (给我 / 给您, 请您 / 我们会), so each sentence is read on its own and one that
 * offers, reports, promises or conditions a price never counts as asking for it.
 */

import { findDueSpans, resolveDueText } from "../pim/commitment-due.js";
import type { CustomerRequest } from "./customer-reply-deadline.js";

/**
 * What the database looks for, beside the English and Korean terms, before this
 * reader decides. The body list is short: each term is one more match over
 * every mail in the window.
 */
export const CHINESE_BODY_SEARCH_TERMS = ["报价", "報價", "多少钱", "多少錢"] as const;
export const CHINESE_SHORT_SEARCH_TERMS = [
  ...CHINESE_BODY_SEARCH_TERMS,
  ..."估价 估價 单价 單價 价格 價格 价钱 價錢 什么价 什麼價 价位 價位 费用 費用 收费 收費 运费 運費".split(
    " ",
  ),
  ..."几多 幾多 多少 怎么算 怎麼算 预算 預算 个价 個價 次价 次價 报给 報給 报过来 報過來 价发 價發".split(" "),
] as const;

/** An earlier mail quoted below: a ">" line, a header of it, or a separator. */
const QUOTED_BELOW =
  /^(?:\s*>|\s*-{2,}\s*(?:原始邮件|原始郵件|转发的?邮件|轉寄的?郵件|Original Message|Forwarded message)|\s*(?:发件人|發件人|寄件者|寄件人|发送时间|From)\s*[:：]|.{0,120}(?:写道|寫道|wrote)\s*[:：]\s*$)/im;
const MAX_CHARS = 16_000;
const MAX_REASON_CHARS = 240;

/** Something handed over: "a quote". */
const QUOTE_NOUN =
  "(?:(?<![、按需])(?:总|總)?[报報](?:一?[个個])?(?:总|總)?[价價](?:[单單表])?(?!、|的)|估[价價]|[价價]目表|稿酬)";
/** What something costs: said in many mails that ask for no price. */
const PRICE_NOUN =
  "(?:(?<![评評代廉原特降涨漲定])[价價](?:格表?|钱|錢|位)?(?![格页頁角值廉鏈链單单]|那|相同|一[样樣])|[租佣课課][金酬]|(?<![免浪消经經续續付缴繳学學])[费費](?:用|率)?(?!中心|[为為心力])|收[费費])";
const ANY_PRICE = `(?:${QUOTE_NOUN}|${PRICE_NOUN})`;
const HOW_MUCH =
  "(?:多少[钱錢]|几多|幾多|(?:怎|[点點])[么麼]?[样樣]?(?:收[费費]|算|卖|賣|[计計][价價费費])|多少一|[什咩][么麼]?[价價]|人均多少|多少[预預]算|(?:花|要|收|需要?)(?:大概|大约|大約)?多少)";
const WHAT = "(?:多少|几多|幾多|怎[么麼样樣]|如何|什[么麼]|大[概约約]|[吗嗎呢])";

/** 多少钱 that asks nothing: "不是多少钱能衡量的", "多少钱都愿意". */
const NO_QUESTION = /不是多少|多少[钱錢](?:都|也|能[衡买買])|[无無不][论論管]多少/;
/**
 * The sentence is about a price that exists, is offered, promised or put off,
 * or that somebody else owes.
 */
const NOT_ASKING = new RegExp(
  [
    "附上.{0,12}[报報][价價]|[随隨]信附|附件[是为為]|如附件|[请請][您你]?查[收阅閱]|[请請]参考|敬[请請]参考",
    "[报報][价價][单單]?(?:.{0,6}已|有效|收到|通[过過]|没[问問]题|沒[问問]題)|(?:收到|感[谢謝]|[谢謝]{2}).{0,12}[报報][价價]",
    "我(?:[们們]|司|方)?(?:[会會]|[将將]|明天|稍后|稍後).{0,20}(?:[发發]|提供|[给給]|回)",
    "[发發给給寄][给給]?(?:您|你|[贵貴]司).{0,4}(?:[报報][价價]|$)|[为為](?:您|你).{0,6}[报報][价價]",
    "[您你].{0,3}(?:是否|要不要|需不需要).{0,16}[报報][价價]|免[费費]估|[点點][击擊]|[价價][格钱錢].{0,8}(?:天|周|月)[内內]有效",
    "[如若](?:需|果?需要|有需).{0,16}[报報][价價]|[欢歡]迎.{0,12}(?:洽|咨|諮|来[电電]|來[电電]|索取|[联聯][系繫絡络])",
    "(?:以后|以後|下次|将来|將來|日后|日後).{0,20}(?:[报報]|找)",
    "[报報][价價]的?(?:事|[问問]題|问题)?已|已[经經]?(?:[让讓]|[请請]|批|通|[决決]定)|[选選][择擇]了",
    "(?:统一|統一)?(?:上[调調]|下[调調]|[涨漲])",
  ].join("|"),
  "u",
);
/** Money that is being paid, changed or advertised. A plain "how much" still asks. */
const OTHER_MONEY =
  /[缴繳]|支付|付(?:款(?![条條]件|方式)|清)|[转轉][账帳]|[汇匯]款|[报報][销銷]|退款|特[价價]|元起|低至|\d折|限[时時]|[锁鎖]定|以免|[报報]上去|[没沒]意[见見]|就[这這][么麼樣样]定|[签簽][核回]|[价價](?:格?表|[单單]).{0,4}[发發][您你]了|同行|[按照](?:您|你|[贵貴]司)的?[报報][价價]|[费費]用(?:按|不[变變]|照)|照[旧舊]|[费價价][用格](?:没|沒)[问問]题|我(?:再|先)?看(?:一?看|一?下)|(?:核[对對]|[确確][认認]).{0,6}(?:金[额額]|[费費]用|[价價]格)/u;
const REQUEST =
  "(?:[请請]|麻[烦煩]|[烦煩]|[劳勞]|[恳懇]|[邀盼望]|希望|想|能|可以|可否|方便|需要|[帮幫])";
const TO_ME = "(?:[给給](?:我|[个個]|一|出|到)|我)";
const TELL =
  "(?:咨[询詢]|[谘諮][询詢]|[询詢][问問价價]|[请請][问問]|了解|瞭解|知道|告知|告[诉訴]|提供|[发發](?:我|一|[个個]|[给給])|[说說]明|[报報](?![价價]))";

const PRICE_QUESTION = new RegExp(`${HOW_MUCH}|${ANY_PRICE}.{0,16}${WHAT}`, "u");
const QUOTE_ASKS = [
  `${REQUEST}.{0,40}${QUOTE_NOUN}`,
  `${TELL}.{0,24}${PRICE_NOUN}`,
  `${PRICE_NOUN}.{0,10}(?:[发發][给給回]?我|[发發]回|[报報](?:送|[给給过過]))`,
  `${QUOTE_NOUN}.{0,14}(?:[须須应應][于於]?|再[给給]|[给給]到|[发發][给給]?我)|求[报報][价價]|[询詢][价價](?![单單]?已)`,
  "[报報][给給]我|[报報][个個][数數]|[算出][个個一]?[下次]?[价價]",
  `${PRICE_NOUN}.{0,6}重新算|重新算.{0,6}${PRICE_NOUN}`,
  `${ANY_PRICE}.{0,20}(?:(?<!申)[请請]|麻[烦煩]).{0,20}(?:[报報发發寄回][给給]?(?:我|一下)?|提供)`,
  `${TO_ME}.{0,8}${ANY_PRICE}|${ANY_PRICE}.{0,6}[给給]我`,
  "[报報估](?:一?[个個]).{0,4}[价價]|[报報估]一[下次](?!喜|名|[备備]|警)|重新[报報估]",
].map((pattern) => new RegExp(pattern, "u"));

const ANSWER =
  "(?:回[复覆復](?!正常)|答[复覆復]|回[信函我]|回.{0,3}[邮郵]件|告[诉訴]我|告知|[让讓]我(?:[们們])?知道|[准準][话話]|[说說]一?[声聲]|跟我(?:[们們])?[说說]|[确確][认認]|[给給].{0,6}(?:[回答][复覆復]|回[个個]?[音话話]|[个個]?信)|覆我)";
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

const asksQuote = (sentence: string) =>
  !NO_QUESTION.test(sentence) &&
  !NOT_ASKING.test(sentence) &&
  (PRICE_QUESTION.test(sentence) ||
    (!OTHER_MONEY.test(sentence) && QUOTE_ASKS.some((pattern) => pattern.test(sentence))));

/**
 * The request in a Chinese mail, or null. A quote outranks an answer, and is
 * undated when its deadline is missing or not one instant; an answer counts
 * only with a deadline, as in the English and Korean reader.
 */
export function classifyChineseRequest(
  text: string,
  referenceDate: Date,
  timeZone: string,
  quoteOnly = false,
): CustomerRequest | null {
  const sentences = sentencesOf(text);
  const quotes = sentences.filter(asksQuote);
  if (quotes.length > 0) {
    const read = (part: string) => deadlinesOf(part, referenceDate, timeZone);
    const dated = quotes
      .map((reason) => {
        // "先回我能不能来，报价周五前给到": the price's own clause has its own date.
        const own = reason
          .split(/[，,；;]/u)
          .filter(asksQuote)
          .flatMap(read);
        return { reason, all: own.length > 0 ? own : read(reason) };
      })
      .filter(({ all }) => all.length > 0);
    const due = settled(dated.flatMap(({ all }) => all));
    const reason = (dated[0]?.reason ?? quotes[0]).slice(0, MAX_REASON_CHARS);
    return due
      ? { kind: "dated", due: { ...due, reason, quote: true } }
      : { kind: "undated", reason };
  }
  if (quoteOnly) return null;
  for (const reason of sentences) {
    if (!ANSWER_ASK.test(reason) || NO_ANSWER_ASKED.test(reason)) continue;
    const all = deadlinesOf(reason, referenceDate, timeZone);
    const due = settled(all);
    if (due)
      return {
        kind: "dated",
        due: { ...due, reason: reason.slice(0, MAX_REASON_CHARS), quote: false },
      };
  }
  return null;
}
