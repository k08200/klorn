// FROZEN REFERENCE, do not edit: mail/gmail-quote-delivery.ts as it was on main
// at 513db23, before the detector was reworked. The differential test holds the
// new detector to it: with every flag unset, the new one may never deliver
// where this one does not. Only the import path below differs from the original.

/**
 * Conservative "was a quote actually delivered?" check for one outbound Gmail
 * reply that has already passed the customer-reply provenance checks
 * (same thread, later SENT, customer recipient, In-Reply-To/References
 * ancestry, not auto-submitted, not a draft).
 *
 * Only the sender's newly written text and attachment NAMES are read. The
 * message is fetched with a field mask, attachment bytes are never requested
 * through the attachments endpoint, and nothing here is logged or sent to a
 * model. Anything ambiguous returns false, which keeps the request on Today.
 *
 * Supported evidence (both require an explicit present/past statement in the
 * newly written text, and no hedge, promise or history wording around any
 * quote mention):
 *   - a quote statement that refers to an attachment ("attached is our quote",
 *     "견적서 첨부드립니다", "附件是报价") AND an attachment whose file name names
 *     a quote/estimate;
 *   - an inline quote whose amount is local to the quote itself: either inside
 *     the same declarative sentence ("Here is our quote: $450.", "Our quote is
 *     $450.", "견적 금액은 450만원입니다.", "报价为1,200元。") or on the directly
 *     following line explicitly labelled as the total ("Here is our quote:" then
 *     "Quote total: $450"). Amounts elsewhere in the reply never count.
 *
 * Intentionally unsupported (stays pending): quotes only in the quoted
 * original, attachments whose names don't mention a quote, links to a quote
 * portal, non-UTF-8 text parts, very large text parts, forwards (including
 * attached message/rfc822 parts, which are never traversed), quote
 * request/update wording, unrelated amounts (deposits, invoices, payments),
 * and replies that promise a quote later.
 */

import type { gmail_v1 } from "googleapis";
import { htmlToPlainText } from "../../../mail/email-text.js";

export const QUOTE_MESSAGE_TIMEOUT_MS = 4_000;

const MAX_PART_DEPTH = 5;
const MAX_TEXT_PART_BYTES = 200_000;
const MAX_TEXT_CHARS = 16_000;

function partsMask(depth: number): string {
  const part = "partId,mimeType,filename,body(size,data)";
  return depth <= 0 ? part : `${part},parts(${partsMask(depth - 1)})`;
}

/**
 * Field mask for the single-message projection: identity, labels, headers on
 * the root only, and each part's type, file name and inline text. Attachment
 * parts carry an attachmentId instead of data, and attachmentId is not
 * requested, so no attachment can be fetched from this response.
 */
export const QUOTE_MESSAGE_FIELDS = `id,threadId,labelIds,internalDate,payload(headers(name,value),${partsMask(
  MAX_PART_DEPTH,
)})`;

export async function readQuoteMessage(
  gmail: gmail_v1.Gmail,
  id: string,
): Promise<gmail_v1.Schema$Message> {
  const response = await gmail.users.messages.get(
    { userId: "me", id, format: "full", fields: QUOTE_MESSAGE_FIELDS },
    { timeout: QUOTE_MESSAGE_TIMEOUT_MS },
  );
  return response.data;
}

type Part = gmail_v1.Schema$MessagePart;

/**
 * Flattens the part tree. An attached message (message/rfc822) is a forward,
 * not newly written content, so neither it nor anything inside it is visited.
 */
function walk(part: Part | undefined, depth: number, out: Part[]) {
  if (!part || depth > MAX_PART_DEPTH) return out;
  if (part.mimeType?.toLowerCase() === "message/rfc822") return out;
  out.push(part);
  for (const child of part.parts ?? []) walk(child, depth + 1, out);
  return out;
}

function decodeText(part: Part | undefined): string {
  const data = part?.body?.data;
  const size = part?.body?.size ?? 0;
  if (!data || size > MAX_TEXT_PART_BYTES || data.length > (MAX_TEXT_PART_BYTES * 4) / 3 + 4) {
    return "";
  }
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf-8");
}

const TEXT_QUOTE_BOUNDARY =
  /^[ \t]*(?:>|.*\b(?:wrote|writes)\s*:\s*$|.*님이\s*작성(?:함|했습니다)?\s*:\s*$|.*写道\s*[:：]\s*$|-{2,}\s*(?:Original Message|Forwarded message|전달된 메시지|原始邮件|转发的邮件)|_{5,}\s*$|(?:From|Sent|보낸 사람|发件人)\s*[:：])/im;
const HTML_QUOTE_BOUNDARY =
  /<(?:div|blockquote)\b[^>]*class\s*=\s*["'][^"']*\b(?:gmail_quote|gmail_attr|gmail_extra)\b|<blockquote\b|\bid\s*=\s*["'](?:divRplyFwdMsg|appendonsend|mail-editor-reference-message-container)["']/i;

/** The newly written text of a message; quoted history below a reply boundary is cut. */
export function composedText(message: gmail_v1.Schema$Message): string {
  const parts = walk(message.payload, 0, []).filter((part) => !part.filename);
  const plain = parts.find((part) => part.mimeType?.toLowerCase() === "text/plain");
  const html = parts.find((part) => part.mimeType?.toLowerCase() === "text/html");
  let text = decodeText(plain);
  if (!text.trim()) {
    const markup = decodeText(html);
    const cut = markup.search(HTML_QUOTE_BOUNDARY);
    text = htmlToPlainText(cut >= 0 ? markup.slice(0, cut) : markup);
  }
  text = text.slice(0, MAX_TEXT_CHARS);
  return (text.split(TEXT_QUOTE_BOUNDARY, 1)[0] ?? "").replace(/[’‘]/g, "'").trim();
}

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

function attachmentNames(message: gmail_v1.Schema$Message): string[] {
  return walk(message.payload, 0, [])
    .map((part) => part.filename?.trim() ?? "")
    .filter(Boolean);
}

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
 * True only for explicit, present-tense delivery of a quote in the newly
 * written text, backed by a quote-named attachment or an amount stated as the
 * quote itself.
 */
export function deliversQuote(message: gmail_v1.Schema$Message): boolean {
  const subject =
    message.payload?.headers?.find((header) => header.name?.toLowerCase() === "subject")?.value ??
    "";
  if (FORWARD_SUBJECT.test(subject)) return false;
  const text = composedText(message);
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
  if (attached && attachmentNames(message).some((name) => QUOTE_FILENAME.test(name))) return true;
  return inlineQuote(sentences);
}
