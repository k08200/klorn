/**
 * Main's quote-delivery rule as it was before the detector was reworked
 * (513db23), kept word for word. It decides alone while both
 * QUOTE_EVIDENCE_V2_ENABLED and QUOTE_PRICE_EVIDENCE_ENABLED are closed to a
 * user, so that with the flags unset nothing changes for them:
 *   - a present-tense "attached is our quote" statement, no hedge on any quote
 *     mention, and an attachment whose file name names a quote; or
 *   - one of a few exact sentences that state the quote and its amount.
 *
 * Only the text extraction differs from main (it is bounded; see
 * gmail-quote-delivery.ts), and where that could change the text this rule
 * would have read, the caller keeps the customer instead of calling it.
 */

const MAIN_TEXT_QUOTE_BOUNDARY =
  /^[ \t]*(?:>|.*\b(?:wrote|writes)\s*:\s*$|.*님이\s*작성(?:함|했습니다)?\s*:\s*$|.*写道\s*[:：]\s*$|-{2,}\s*(?:Original Message|Forwarded message|전달된 메시지|原始邮件|转发的邮件)|_{5,}\s*$|(?:From|Sent|보낸 사람|发件人)\s*[:：])/im;

const QUOTE_NOUN = /\b(?:quotes?|quotations?|estimates?)\b|견적|报价|估价/i;
const QUOTE_FILENAME = /quot|estimat|견적|报价|估价|見積/i;
const FORWARD_SUBJECT = /^\s*(?:fwd?|fw|전달|转发)\s*[:：]/i;

const ATTACHED_STATEMENT = [
  /\b(?:(?:i|we)(?:'ve|\s+have)?\s+(?:attached|enclosed)|(?:please\s+)?find\s+(?:attached|enclosed)|attached\s+(?:is|are|please\s+find|you\s+will\s+find)|enclosed\s+(?:is|are)|(?:i|we)(?:'m|'re|\s+am|\s+are)\s+(?:attaching|enclosing))\b[^.!?\n]{0,60}\b(?:quotes?|quotations?|estimates?)\b/i,
  /\b(?:quotes?|quotations?|estimates?)\b[^.!?\n]{0,40}\b(?:is|are)\s+(?:attached|enclosed)\b/i,
  /견적(?:서)?[^.!?\n]{0,20}첨부(?:해\s*드립|하여\s*드립|드립|했습|하였습|합니|해\s*드려|드려)/,
  /첨부(?:한|된|해\s*드린|드린|파일)[^.!?\n]{0,12}견적/,
  /(?:附件|附上|随附)[^。！？\n]{0,20}(?:报价|估价)|(?:报价|估价)(?:单)?[^。！？\n]{0,10}(?:见附件|已附上)/,
];

// One concrete amount: a currency symbol, an ISO code or a currency word must
// sit directly on the number.
const CODE = "(?:USD|EUR|GBP|KRW|JPY|CNY|RMB)";
const NUMBER = "\\d[\\d,]*(?:\\.\\d+)?";
const AMT = `(?:(?:US|HK|CA?|AU?)?[$€£¥₩]\\s?${NUMBER}(?:\\s?${CODE})?|(?:${CODE}|人民币)\\s?${NUMBER}(?:\\s?(?:元|원))?|${NUMBER}\\s?(?:${CODE}|dollars?|euros?|pounds?|만\\s*원|원|元|달러|人民币))(?![A-Za-z\\d])`;

// English building blocks.
const Q = "(?:quote|quotation|estimate)";
const MOD = "(?:(?:updated|revised|final|full|total|formal)\\s+)?";
const FOR = "(?:\\s+for\\s+[^:$€£¥₩\\d]{1,40}?)?";
const GREET = "(?:(?:hi|hello|dear|thanks|thank\\s+you)\\b[^,]{0,40},\\s*)?";
const OWNER = "(?:our|my|the|your)";
const TAX_EN = "(?:\\s*(?:(?:\\+|plus)\\s*(?:VAT|tax)|(?:incl|excl)\\w*\\s+(?:VAT|tax)))?";
const TAX_KR = "(?:\\s*\\((?:VAT|부가세)\\s*(?:포함|별도)\\))?";
const TAX_ZH = "(?:\\s*[(（](?:含税|不含税)[)）])?";

/** A single declarative sentence that states the quote AND its amount. */
const QUOTE_WITH_AMOUNT = [
  new RegExp(
    `^${GREET}(?:here(?:'s|\\s+is)|below\\s+is)\\s+${OWNER}\\s+${MOD}${Q}${FOR}\\s*[:：-]\\s*${AMT}`,
    "i",
  ),
  new RegExp(
    `^${GREET}${OWNER}\\s+${MOD}${Q}${FOR}\\s+(?:is|comes\\s+to|totals|amounts\\s+to)(?:\\s+as\\s+follows)?\\s*[:：]?\\s*${AMT}`,
    "i",
  ),
  new RegExp(
    `^(?:저희\\s*)?견적(?:서|가|\\s*금액|\\s*총액)?\\s*(?:은|는)\\s*(?:(?:아래|다음)과\\s*같습니다\\s*[:：]\\s*)?(?:총\\s*)?${AMT}${TAX_KR}\\s*(?:입니다|이에요|예요)?\\s*$`,
    "i",
  ),
  new RegExp(
    `^(?:我们的|我方的?)?(?:报价|估价)(?:单)?(?:总额|总价|金额)?(?:为|是|如下\\s*[:：])\\s*[:：]?\\s*(?:总计\\s*)?${AMT}${TAX_ZH}\\s*$`,
    "i",
  ),
];

/** A sentence that announces the quote with nothing else; the amount must follow on the next line. */
const QUOTE_LEAD_IN = [
  new RegExp(
    `^${GREET}(?:(?:here(?:'s|\\s+is)|below\\s+is)\\s+${OWNER}\\s+${MOD}${Q}${FOR}|${OWNER}\\s+${MOD}${Q}${FOR}\\s+is\\s+as\\s+follows|please\\s+(?:see|find)\\s+${OWNER}\\s+${MOD}${Q}${FOR}\\s+below)\\s*[:：]?\\s*$`,
    "i",
  ),
  /^(?:저희\s*)?견적(?:서|\s*금액)?\s*(?:은|는)\s*(?:아래|다음)과\s*같습니다\s*[:：]?\s*$/,
  /^(?:아래|다음)과\s*같이\s*견적(?:을|서를)?\s*(?:드립니다|안내\s*드립니다|보내\s*드립니다|전달\s*드립니다)\s*[:：]?\s*$/,
  /^(?:我们的|我方的?)?(?:报价|估价)(?:单)?如下\s*[:：]?\s*$/,
];

/** The line directly after a lead-in, explicitly labelled as the quote total. */
const QUOTE_TOTAL_LINE = [
  new RegExp(
    `^(?:${Q}\\s+)?total(?:\\s+(?:price|amount|cost))?\\s*[:：-]\\s*${AMT}${TAX_EN}\\s*$`,
    "i",
  ),
  new RegExp(
    `^(?:견적\\s*)?(?:합계|총액|총\\s*금액|금액|견적가)\\s*[:：]\\s*${AMT}${TAX_KR}\\s*$`,
    "i",
  ),
  new RegExp(`^(?:报价)?(?:总计|合计|总价|总额|金额)\\s*[:：]\\s*${AMT}${TAX_ZH}\\s*$`, "i"),
];

// Wording that marks an amount or a quote mention as something other than the
// quote being delivered (requests, status updates, deposits, invoices, payments).
const NOT_A_QUOTE_AMOUNT =
  /\b(?:requests?|requested|updates?|status|deposits?|invoices?|receipts?|payments?|paid|refunds?|balance|orders?)\b|입금|계약금|선금|결제|청구|영수|요청|업데이트|주문|定金|押金|订金|发票|付款|已付|请求|更新|订单/i;

// Promise, hedge, negation and history wording. Any quote mention with one of
// these makes the whole message ambiguous.
const HEDGE = [
  /\b(?:will|shall|going\s+to|gonna|soon|shortly|later|tomorrow|next\s+(?:week|day|month)|once|after\s+(?:we|i)|when\s+(?:we|i)|on\s+(?:the|its)\s+way|to\s+follow|follow(?:ing)?\s+up|working\s+on|prepar(?:e|ing)|review(?:ing)?|drafts?|pending|not|no\s+longer|previous(?:ly)?|last\s+(?:week|month|year|time)|earlier|ago|before)\b|'ll\b|n't\b/i,
  /드리겠|드릴게|드릴\s*예정|예정|준비|검토|곧|나중|추후|내일|다음\s*주|이후|않|못|아직|지난|이전|전에/,
  /将|会|稍后|明天|准备|尚未|还没|之前|上次/,
];

const SENTENCES = /\r?\n|[!?。！？]+\s*|\.(?:\s+|$)/;

function inlineQuote(sentences: string[]): boolean {
  return sentences.some((sentence, index) => {
    if (NOT_A_QUOTE_AMOUNT.test(sentence)) return false;
    if (QUOTE_WITH_AMOUNT.some((re) => re.test(sentence))) return true;
    if (!QUOTE_LEAD_IN.some((re) => re.test(sentence))) return false;
    const next = sentences[index + 1];
    return (
      next !== undefined &&
      !NOT_A_QUOTE_AMOUNT.test(next) &&
      QUOTE_TOTAL_LINE.some((re) => re.test(next))
    );
  });
}

/**
 * @param body the message's own body text, quoted history included
 * @param names every attachment file name on the message
 */
export function mainRuleDelivers(subject: string, body: string, names: readonly string[]): boolean {
  if (FORWARD_SUBJECT.test(subject)) return false;
  const text = (body.split(MAIN_TEXT_QUOTE_BOUNDARY, 1)[0] ?? "").replace(/[’‘]/g, "'").trim();
  if (!text) return false;
  const sentences = text
    .split(SENTENCES)
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const mentions = sentences.filter((sentence) => QUOTE_NOUN.test(sentence));
  if (!mentions.length || mentions.some((sentence) => HEDGE.some((re) => re.test(sentence)))) {
    return false;
  }
  const attached = mentions.some((sentence) => ATTACHED_STATEMENT.some((re) => re.test(sentence)));
  if (attached && names.some((name) => QUOTE_FILENAME.test(name))) return true;
  return inlineQuote(sentences);
}
