/**
 * A second reader for "is this customer asking us for a price?", used only
 * where main's reader (classifyCustomerRequest) found nothing and only for a
 * user QUOTE_REQUEST_V2_ENABLED is open to. Main's reader matches whole
 * sentences against a grammar of known request forms, which is exact and
 * misses most of how customers really write ("shoot me a price on 90 shirts",
 * "명함 200매 얼마에요"). This one reads features instead.
 *
 * Listing a mail that is not a request is the error to avoid, so a mail is a
 * quote request only when ALL of these hold:
 *   1. THE PRICE IS WHAT IS ASKED. One of the mail's own sentences asks for a
 *      price: a price question ("how much", "what would that cost", "what's
 *      the damage", "X 얼마에요"), a request whose object is a price ("send me
 *      a quote", "need pricing on", "견적 부탁드립니다"), or a short fragment
 *      that opens or closes on the price word ("Price for 500 stickers?").
 *   2. THERE IS A JOB TO PRICE. The mail or its subject carries a quantity or
 *      a size, or the ask names a quote for a thing ("a quote for lettering").
 *   3. NOTHING IS ALREADY UNDER WAY. No sign anywhere in the mail of a quote
 *      already given, an order, a payment, a proof, or a settled price: those
 *      mails ask about something that exists, not for a new price.
 *   4. THE SENDER IS THE BUYER. Not someone pricing for the reader ("so I can
 *      price it for you", "what we charge", "무료 견적"), and not a personal
 *      or third-party money question ("how much was the hotel?", "얼마 주고
 *      샀어?").
 *   5. THE WORD MEANS PRICE. Not "quote me on this", "rate our service", "an
 *      estimate of when", "at what cost".
 *
 * Deterministic: regular expressions over at most MAX_CHARS of text, no I/O.
 */

import { featureOpenTo } from "../config.js";
import { QUOTE_BODY_SEARCH_TERMS, QUOTE_SHORT_SEARCH_TERMS } from "./customer-reply-deadline.js";

export const QUOTE_REQUEST_V2_FLAG = "QUOTE_REQUEST_V2_ENABLED";

export function quoteRequestV2OpenTo(userId: string | undefined): boolean {
  return userId !== undefined && featureOpenTo(userId, [QUOTE_REQUEST_V2_FLAG]);
}

/**
 * What the database shortlist also looks for when the flag is open. Main's six
 * body terms find a request only when it says "quote", "estimate", "how much"
 * or "price for"; these add the price words a request is usually made with.
 * Each was kept for the requests it finds per ordinary mail it lets in,
 * measured on the fixtures (bench:quote-request): "pric", "cost", "charge" and
 * the Korean price words are worth it, a bare "rate", "total" or "금액" is not.
 * Requests with no price word at all ("what am I in for?") stay out of reach
 * of a keyword shortlist.
 */
const EXTRA_SEARCH_TERMS = [
  "howmuch",
  "pric",
  "cost",
  "charge",
  "what would",
  "what do you",
  "rate for",
  "rates for",
  "your rate",
  "ballpark",
  "얼마",
  "가격",
  "단가",
  "비용",
  "금액이",
  "예산",
] as const;
export const QUOTE_BODY_SEARCH_TERMS_V2 = [...QUOTE_BODY_SEARCH_TERMS, ...EXTRA_SEARCH_TERMS];
export const QUOTE_SHORT_SEARCH_TERMS_V2 = [...QUOTE_SHORT_SEARCH_TERMS, ...EXTRA_SEARCH_TERMS];

const MAX_CHARS = 16_000;

// Where the quoted earlier mail starts.
const QUOTED =
  /^[ \t]*(?:>|.{0,200}\b(?:wrote|writes)\s*:\s*$|.{0,200}(?:작성|쓴\s*(?:글|메시지))\s*[:：]\s*$|[-_=]{2,}.{0,40}(?:Original|Forwarded|원본|전달)|[*_]{0,2}(?:From|Sent|보낸\s*사람)[*_]{0,2}\s*[:：])/im;

// ── 1. The price is what is asked ───────────────────────────────────────────

const PRICE_NOUN_EN =
  "(?:quotes?|quotations?|estimates?|pric(?:e|es|ing)|costs?|rates?|fees?|totals?|numbers?|figures?|ballpark|budget|labou?r)";
const ASKS_EN = [
  // A price question.
  /\bhow\s*m[uc]{2}h\b(?!\s+(?:notice|time|longer|more\s+time|space|room|of\b|can\b|could\b|should\s+(?:we|i)\s+(?:each|bring|buy|order|get|tip)|shall\b|do\s+(?:i|we)\b|did\b|was\b|were\b))(?!\s+\w+(?:\s+\w+){0,2}\s+(?:should|is\s+left|are\s+left|do\s+(?:i|we|you)\s+need|is\s+needed)\b)/i,
  /\bhowmuch\b/i,
  new RegExp(
    `\\bwhat(?:['’]?s|s|\\s+is|\\s+are|\\s+would|\\s+will|\\s+do|\\s+does|\\s+kind\\s+of|\\s+sort\\s+of)\\b[^.?!]{0,60}\\b(?:${PRICE_NOUN_EN}|damage|charge|yours|cost|run|be|come\\s+to|set\\s+(?:me|us)\\s+back|go(?:es)?\\s+for|talking)\\b`,
    "i",
  ),
  /\bwhat\s+(?:am\s+i|are\s+we|would\s+(?:i|we)\s+be)\s+(?:looking\s+at|in\s+for|talking)\b/i,
  /\bhow\s+much\s+(?:are\s+)?we\s+talking\b/i,
  // A request whose object is a price.
  new RegExp(
    `\\b(?:send|give|get|shoot|provide|tell|e-?mail|text)\\s+(?:me|us|over)\\b[^.?!]{0,40}\\b${PRICE_NOUN_EN}\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:provide|send|give|prepare|put\\s+together)\\s+(?:an?\\s+|some\\s+|your\\s+)?(?:\\w+\\s+)?${PRICE_NOUN_EN}\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:need|want|like)\\s+to\\s+(?:know|get|find\\s+out)\\s+(?:the\\s+|your\\s+|an?\\s+)?${PRICE_NOUN_EN}\\b`,
    "i",
  ),
  /\b(?:any\s+idea|an\s+idea\s+of|a\s+sense\s+of|to\s+know|know)\s+what\b[^.?!]{0,90}\b(?:costs?|run|runs|come\s+to|goes?\s+for|be)\b/i,
  /\bwhat\s+should\s+(?:i|we)\s+(?:budget|expect\s+to\s+pay|plan\s+for)\b|\bhow\s+much\s+should\s+(?:i|we)\s+budget\b/i,
  /\bwhat\s+(?:it|that|this|they)(?:['’]d|\s+would)\s+(?:be|cost|run)\b/i,
  /\bwhat\s+(?:the|your)\s+(?:charge|price|cost|fee|rate)\b/i,
  /\btell\s+(?:me|us)\s+what\s+you(?:['’]d|\s+would)\s+charge\b/i,
  new RegExp(
    `\\b(?:need|want|require|after|looking\\s+for|looking\\s+to\\s+get|like|love|(?:can|could|may)\\s+(?:i|we)\\s+(?:please\\s+)?(?:get|have)|request|requesting|asking\\s+for|interested\\s+in)\\s+(?:an?\\s+|some\\s+|your\\s+|the\\s+)?(?:rough\\s+|quick\\s+|ballpark\\s+|best\\s+)?${PRICE_NOUN_EN}\\b(?!\\s+(?:is|are|was|were)\\b)`,
    "i",
  ),
  new RegExp(
    `\\b(?:let\\s+(?:me|us)\\s+know|letting\\s+(?:me|us)\\s+know)\\b[^.?!]{0,90}\\b(?:${PRICE_NOUN_EN}|charge|cost|run|be)\\b`,
    "i",
  ),
  /\b(?:please|pls|plz|kindly|can\s+(?:you|u)|could\s+(?:you|u)|would\s+(?:you|u))\s+(?:please\s+)?(?:quote|price)\b(?!\s+(?:me\s+on|you|him|her|them)\b)/i,
  /\bquote\s+(?:please|pls|plz)\b/i,
  /\b(?:what\s+do|do)\s+(?:you|u|ya|y['’]?all|you\s+guys)\s+(?:usually\s+|normally\s+)?charge\b|\byou(?:['’]d|\s+would)\s+charge\b/i,
  new RegExp(`\\bdo\\s+(?:you|u)\\s+have\\s+(?:any\\s+)?${PRICE_NOUN_EN}\\b`, "i"),
  new RegExp(`\\byour\\s+(?:best\\s+)?${PRICE_NOUN_EN}\\b[^.!]{0,40}\\?`, "i"),
];
const MAX_FRAGMENT_WORDS = 10;
/** Only the plain price words make a fragment an ask; "Same contact number." is not one. */
const FRAGMENT_NOUN = "(?:quotes?|quotations?|estimates?|pric(?:e|es|ing)|costs?|rates?|ballpark)";
/** A fragment asks when it opens on the price word and names a thing, or closes on it. */
const FRAGMENT = new RegExp(
  `^(?:total\\s+)?${FRAGMENT_NOUN}\\s+(?:for|of|on|to|per|and)\\s+(?:\\d|an?\\b|the\\b|\\w{3,})|^(?:total\\s+)?${FRAGMENT_NOUN}\\s*\\?|\\b${FRAGMENT_NOUN}(?:\\s+(?:please|pls|plz|thanks|thx))?\\s*\\??[\\s.]*$`,
  "i",
);
const KOREAN_PRICE =
  /견적|가격|단가|비용|금액|요금|요율|제작비|가공비|수리비|인쇄비|촬영비|시공비|공임|얼만|얼마(?!나)|얼마나\s*(?:들|드나|될|되나|나올|나오|하나요|해요|받)|(?:비용|가격|금액|돈|예산)[^.?!]{0,12}얼마나|예산/;
const KOREAN_ASK =
  /부탁|주세요|주실|주시면|주시기|바랍니다|알려|궁금|문의|요청\s*(?:드립|합니다|드려요)|싶습니다|싶어요|싶은데|필요합니다|필요해요|필요한데|어떻게\s*되|얼마|얼만|뽑아\s*주|가능할까요|가능한가요|되나요|될까요|드나요|들까요|인가요|나요|까요|[?？]\s*$|(?:가격|단가|비용|금액|견적)(?:이|은|는|도)?\s*(?:요|좀)?\s*$/;

// ── 2. A job to price ───────────────────────────────────────────────────────

const QUANTITY =
  /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|couple|few|several|both|pair)\b|[한두세네]\s*(?:개|장|부|명|대|벌|세트)|여러|몇\s*(?:개|장|부|명)/i;
const GENERIC_SUBJECT =
  /^(?:(?:re|fwd?|fw)\s*:\s*)*(?:quote|quotation|estimate|price|pricing|cost|rates?|question|inquiry|enquiry|request|hi|hello|hey|help|following\s+up|문의|견적|가격|단가|안녕하세요|문의\s*드립니다|견적\s*문의|견적\s*요청|\(no\s+subject\)|\s|[?!.])*$/i;
const QUOTE_FOR_A_THING =
  /\b(?:quotes?|quotations?|estimates?|pric(?:e|ing))\s+(?:for|on)\s+(?!you\b|us\b|me\b)\w{3,}|[가-힣]{2,}\s*(?:견적|가격|단가|비용)/i;

// ── 3. Something is already under way ───────────────────────────────────────

const UNDER_WAY =
  /\b(?:invoices?|receipts?|refund\w*|deposits?|owe|paid|payments?|balance|already|settled\s+on|agreed\s+(?:on\s+)?(?:the\s+|a\s+)?price|proof\s+approved|approved?\s+the\s+(?:proof|quote|estimate)|tracking|quoted|instal?ments?|(?:my|our|the|your|an)\s+order|order\s*(?:#|no\.?|number)|price\s+match|match\s+(?:their|the|that)\s+price|still\s+valid|(?:does|do|is|are)\s+(?:it|that|this|the\s+\w+)\s+include[ds]?|resend|re-?issue)\b|\b(?:your|the|that|this)\s+(?:\w+\s+)?(?:quotes?|quotations?|estimates?|proposal)\b(?!\s+(?:for|on)\b)|\b(?:thanks|thank\s+you)\s+for\s+(?:the|your|sending)\b|\b(?:saw|seen|read|checked)\s+your\s+(?:price|pricing|rates)|\b(?:price|pricing|rate)s?\s+(?:on|in|from)\s+(?:your|the)\s+(?:site|website|web\s*page|page|list|flyer|ad|menu)\b|\b(?:quote|estimate|quotation)\s*(?:#|no\.?|number)\s*\w*\d|\bQ-?\d{3,}\b|\b(?:quote|estimate|quotation)s?\b[^.?!]{0,80}\b(?:is|are|was)\s+(?:attached|enclosed)\b|\b(?:attached|enclosed)\s+(?:is|are)\s+(?:our|the|my|a|an|your)?\s*(?:\w+\s+)?(?:quote|quotation|estimate|invoice|proposal|price\s+list)\b|\bas\s+requested\b|세금계산서|영수증|환불|입금|계약금|잔금|결제|주문\s*(?:건|금액|한|하신)|시안\s*확정|이미|가격은?\s*(?:이미\s*)?정했|정리됐|나눠서|분할|할부|받은\s*견적|견적에서|견적(?:서|은|을)?\s*(?:잘\s*)?받았|제안서|보내\s*주신|주신\s*(?:견적|금액|가격)|주셔서\s*감사|요청하신|맞춰\s*주|조정|할인|수정\s*요청|다시\s*발행|포함된|포함인|가격\s*안내에|견적\s*금액은|견적(?:서)?(?:를|을)?\s*(?:보내|송부|첨부)\s*(?:드립|합니다)|견적이\s*[^.?!]{0,12}나[왔옵]/i;
/** A reply inside a thread that is about a quote: about that quote, unless it says otherwise. */
const REPLY_IN_QUOTE_THREAD = /\b(?:quotes?|quotations?|estimates?|proposal)\b|견적|제안/i;
/** In Korean, "only tell me X" where X is not the price asks for X. */
const ONLY_SOMETHING_ELSE = /(?<!가격|금액|비용|단가|견적)만\s*(?:알려|확인|말씀)|부터\s*확인/;
/** A sum of money written out: the sender states an amount, they do not ask for one. */
const STATED_AMOUNT =
  /[$€£₩]\s?\d|\d[\d,]*\s?(?:원|만\s*원|달러|dollars?|usd|krw)|\b(?:pric(?:e|ing)|costs?|rates?|totals?|quote|estimate)\s*[:=]\s*\d/i;

/**
 * "Separately, we have a new job" or "I asked last week and never heard back":
 * the mail may mention an old order or quote and still ask for a new price, so
 * the under-way test then applies to the asking sentence alone.
 */
const NEW_JOB_OR_CHASE =
  /\b(?:separate(?:ly)?|diff(?:erent)?\s+(?:question|thing|job)|another\s+(?:job|order|thing|question|quote)|new\s+(?:job|order|project)|also\s+need|this\s+time|(?:haven['’]?t|have\s+not|never)\s+heard\s+back|still\s+(?:need|waiting\s+(?:on|for))|following\s+up)\b|별도로|별개로|새\s*건|새로운\s*건|이번엔|이번에는|추가로|다른\s*건|아직\s*(?:못\s*받|답변|회신|연락)|답변이\s*없/i;

// ── 4. The sender is the buyer ──────────────────────────────────────────────

const SENDER_SELLS =
  /\b(?:get|request|claim)\s+(?:a|an|your)\s+(?:free|no-obligation|instant)\s+(?:quote|estimate|consultation)\b|^(?:get|request|claim)\s+(?:a|an|your)\s+(?:quote|estimate)\b|\bfree\s+(?:quote|estimate)\b|\bno-obligation\b|\b(?:if|should)\s+you\s+(?:ever\s+)?need\s+an?\s+(?:quote|estimate)\b|\b(?:call|contact|reply\s+to|e-?mail)\s+us\b|\breply\s+for\b|\b(?:our|my)\s+(?:new\s+|current\s+|usual\s+)?(?:\w+\s+)?(?:prices?|rates?|price\s+list|pricing|fees?)\b|\bwhat\s+we\s+charge\b|\bwe\s+(?:offer|build|provide|specialise|specialize|sell|supply)\b|\bi(?:['’]m|\s+am)\s+with\s+[A-Z]|\b(?:i|we)\s+(?:can|could|will|would)\s+(?:price|quote|send\s+you|show\s+you|offer)\b|\b(?:i|we)(?:['’]ll|['’]d\s+love\s+to)\s+(?:price|quote|send\s+you|show\s+you)\b|\bso\s+(?:that\s+)?(?:i|we)\s+can\s+(?:price|quote)\b|\b(?:price|quote)\s+(?:it|this|that)\s+for\s+you\b|\bquote\s+together\s+for\s+you\b|\bsend\s+you\s+(?:a|an|the|our)\b|\b(?:i|we)\s+quote\b|\bfrom\s+us\b|\bthanks\s+for\s+(?:requesting|your\s+(?:request|inquiry|enquiry|interest))\b|\bprice\s+increase\b|\block\s+in\b|\bcurrent\s+pricing\b|무료\s*견적|견적\s*상담|(?:필요하시면|원하시면|필요하실\s*때)\s*(?:언제든\s*)?(?:연락|문의|말씀)|최저가\s*보장|영업\s*(?:담당|사원)|인상됩니다|단가표\s*첨부|제작합니다|판매합니다|공급합니다|견적(?:을|서를?)?\s*드리|견적서?\s*보내\s*드려|단가를\s*뽑|저희\s*(?:요율|단가|가격|수수료)|줄여\s*드립|설명\s*드리|알려\s*주셔야|(?:견적서?|제안서?)[^.?!]{0,10}드려도\s*될까요|견적\s*(?:낼|내는|낸|내기)/i;
const NOT_THE_READERS_PRICE =
  /\bat\s+(?:that|the)\s+(?:new\s+)?(?:place|restaurant|shop|store|garage)\b|\bthe\s+(?:garage|plumber|dentist|hotel)\b|\b(?:pays|salary|wages?|position|commission|premium|worth|insured|insurance)\b|\bhow\s+much\s+(?:does|do|will|would)\b[^.?!]{0,30}\bpay\b|\bdo\s+you\s+(?:reckon|think)\b|\bwilling\s+to\s+pay\b|\b(?:he|she|they|rep|customer|client)\s+wants?\s+to\s+know\b|\b(?:was|were|did)\b[^.?!]{0,30}\b(?:cost|charge|quote|pay)\b|정비소|그\s*가게|기사가|가액|담보|보험|추정치|급여|월급|연봉|수수료|알바비|월세|보험료|부르던|주고\s*샀|씩\s*내|지급하셨|달라는데|던가요|였죠|였나요|맞죠/i;
/** Korean plain speech (반말): family and friends, not a customer writing to a shop. */
const PLAIN_SPEECH =
  /(?:어|야|까|냐|니|래|자|돼|해|줘|게)\s*[?？]?\s*$|지\s*[?？]\s*$|^(?:형|누나|언니|오빠|엄마|아빠|자기야)[,\s]/;

// ── 5. The word means price ─────────────────────────────────────────────────

const OTHER_MEANING =
  /\brate\s+(?:our|us|your\s+experience|this|the)\b|\bat\s+any\s+rate\b|\bat\s+what\s+cost\b|\bcost-effective\b|\bquote\s+of\s+the\b|\bi\s+estimate\b|\bestimated\b|\bquote\s+(?:me\s+on|you|him|her|them)\b|\bquote\s+for\s+(?:the|our|my)\s+(?:newsletter|article|story|piece|blog|press|paper|magazine|case\s+study)\b|\b(?:exchange|interest|heart|success|hourly\s+rate\s+expectation)\b|\bestimate\s+(?:of|on|for)\s+(?:when|how\s+long|the\s+(?:time|date|delivery|arrival))|\bworth\s+every\b|\btestimonial\b|\bsurvey\b|\b(?:don['’]?t|do\s+not|no)\s+need\b|\bnot\s+(?:asking|looking)\b|평가\s*부탁|시급|이자|나중에/i;

interface Sentence {
  text: string;
  question: boolean;
}

function sentencesOf(text: string): Sentence[] {
  const own = text.slice(0, MAX_CHARS).split(QUOTED, 1)[0] ?? "";
  const out: Sentence[] = [];
  for (const line of own.split(/\r?\n/)) {
    for (const piece of line.split(/(?<=[.!?。！？])\s+/)) {
      const sentence = piece
        .replace(/^[\s>*•·-]+/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (sentence) out.push({ text: sentence, question: /[?？]\s*$/.test(sentence) });
    }
  }
  return out;
}

function asksPrice({ text, question }: Sentence): boolean {
  if (OTHER_MEANING.test(text) || STATED_AMOUNT.test(text)) return false;
  if (/[가-힣]/.test(text)) {
    return (
      KOREAN_PRICE.test(text) &&
      KOREAN_ASK.test(text) &&
      !ONLY_SOMETHING_ELSE.test(text) &&
      !PLAIN_SPEECH.test(text)
    );
  }
  if (ASKS_EN.some((pattern) => pattern.test(text))) return true;
  return (
    text.split(/\s+/).length <= MAX_FRAGMENT_WORDS &&
    FRAGMENT.test(text) &&
    (question || !/\b(?:is|are|was|were|has|have)\b/i.test(text))
  );
}

/**
 * The sentence that asks the reader for a price, or null when the mail is not
 * a quote request (or is unclear, which is treated the same).
 */
export function quoteRequestV2(subject: string, body: string): string | null {
  const sentences = sentencesOf(body);
  if (!sentences.length) return null;
  const whole = sentences.map(({ text }) => text);
  // 3, 4: nothing under way, and the sender is the buyer.
  const fresh = whole.some((text) => NEW_JOB_OR_CHASE.test(text));
  const replyAboutIt =
    /^\s*(?:re|fwd?|fw)\s*:/i.test(subject) &&
    (UNDER_WAY.test(subject) || REPLY_IN_QUOTE_THREAD.test(subject));
  if (!fresh && (replyAboutIt || whole.some((text) => UNDER_WAY.test(text)))) return null;
  if (whole.some((text) => SENDER_SELLS.test(text) || NOT_THE_READERS_PRICE.test(text)))
    return null;
  // 1, 5: the price is what is asked, in the price sense of the word.
  const ask = sentences.find(asksPrice);
  if (!ask || UNDER_WAY.test(ask.text)) return null;
  // 2: a job to price: a quantity or a size, a quote for a named thing, an
  // item in the subject, or a mail that is nothing but the ask.
  const job =
    whole.some((text) => QUANTITY.test(text)) ||
    QUANTITY.test(subject) ||
    QUOTE_FOR_A_THING.test(ask.text) ||
    (subject.trim() !== "" && !GENERIC_SUBJECT.test(subject.trim())) ||
    sentences.length <= 2;
  return job ? ask.text.slice(0, 240) : null;
}
