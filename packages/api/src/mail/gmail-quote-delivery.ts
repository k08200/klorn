/**
 * Conservative "was a quote actually delivered?" check for one outbound Gmail
 * reply that has already passed the customer-reply provenance checks
 * (same thread, later SENT, customer recipient, In-Reply-To/References
 * ancestry, not auto-submitted, not a draft).
 *
 * Only the sender's newly written text and attachment NAMES (plus each part's
 * MIME headers) are read. The message is fetched with a field mask, attachment
 * bytes are never requested through the attachments endpoint, and nothing here
 * is logged or sent to a model. It is deterministic: regular expressions over
 * at most MAX_TEXT_CHARS of text, no I/O.
 *
 * The one error that matters is removing a customer who is still waiting, so
 * anything ambiguous returns false, which keeps the request on Today.
 *
 * What is read: the text above the quoted history and above the signature
 * ("-- ", a closing line followed by a few short lines, a phone footer). Never
 * the quoted original, a forward, or an auto-reply.
 *
 * How a sentence is read. Each sentence that names a quote ("quote",
 * "estimate", "견적", "报价"; the customer's own "quote request" does not
 * count) is tied to the nearest delivery word:
 *   - NOW: an attachment reference, a present or past sending verb ("attached",
 *     "here is", "sent", "보내드립니다", "송부드립니다", "첨부합니다", "发给您",
 *     "请查收"), an amount, or a link;
 *   - LATER: a promise or work in progress ("will send", "to follow",
 *     "tomorrow", "보내드리겠습니다", "드릴게요", "예정", "稍后", "明天").
 * The Korean tense pair is decided here on purpose: "견적서 보내드립니다" is
 * NOW, "견적서 보내드리겠습니다" is LATER, whatever is attached.
 * A LATER sentence about the quote keeps the customer waiting whatever else the
 * reply holds, unless it is conditional on the customer ("if you want a
 * change, we will update the quote", "수정이 필요하시면 다시 보내드리겠습니다").
 * So does a quote called a draft, preliminary or not final.
 *
 * Evidence, any one of which delivers:
 *   - attachment: a NOW sentence about the quote, and a real attachment (not
 *     an image shown inside the body, not a logo, proof, brochure, invoice...).
 *     The file name does not have to name a quote ("scan0012.pdf",
 *     "IMG_1234.jpg"); when it does, any NOW sentence is enough.
 *   - price: an amount stated as a price in a declarative sentence. Not a
 *     question, a budget, a range, a deposit / invoice / payment / refund, an
 *     earlier price, or a guess.
 *   - price table: two or more lines that each end in an amount.
 *   - link: a NOW sentence about the quote that carries a link, or points at
 *     the link on the next line. Not a form to request a quote.
 *
 * Still unsupported (stays pending): a quote sent with no statement at all, a
 * quote in a channel other than this mail ("sent it by text"), prices without
 * a currency ("32만에 가능합니다"), non-UTF-8 or very large text parts.
 */

import type { gmail_v1 } from "googleapis";
import { htmlToPlainText } from "./email-text.js";

export const QUOTE_MESSAGE_TIMEOUT_MS = 4_000;

const MAX_PART_DEPTH = 5;
const MAX_TEXT_PART_BYTES = 200_000;
const MAX_TEXT_CHARS = 16_000;

function partsMask(depth: number): string {
  const part = "partId,mimeType,filename,headers(name,value),body(size,data)";
  return depth <= 0 ? part : `${part},parts(${partsMask(depth - 1)})`;
}

/**
 * Field mask for the single-message projection: identity, labels, headers, and
 * each part's type, file name, MIME headers (Content-Disposition / Content-ID
 * tell a real attachment from an image shown inside the body) and inline text.
 * Attachment parts carry an attachmentId instead of data, and attachmentId is
 * not requested, so no attachment can be fetched from this response.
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

// Where the quoted earlier mail starts in plain text: a ">" line, a reply
// header ("On ... wrote:", "...님이 작성:", "... 写道："), a separator naming
// the original or forwarded mail, a mail-header block, or any line that carries
// an address in angle brackets and ends with a colon.
const TEXT_QUOTE_BOUNDARY =
  /^[ \t]*(?:>|.*\b(?:wrote|writes)\s*:\s*$|.*(?:작성|쓴\s*(?:글|메시지))(?:함|했습니다)?\s*[:：]\s*$|.*写道\s*[:：]\s*$|.*<[^<>\s@]+@[^<>\s]+>.*[:：]\s*$|[-_=]{2,}.*(?:Original|Forwarded|원본|원문|전달|原始|转发|原邮件)|_{5,}\s*$|(?:From|Sent|보낸\s*사람|보낸\s*날짜|发件人|发送时间|寄件者)\s*[:：])/im;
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

// ── Text preparation ────────────────────────────────────────────────────────

const SIGNATURE_DELIMITER =
  /^(?:--\s*|sent from (?:my|the)\b.*|get outlook for\b.*|.*에서 보냄\.?|보낸 기기\s*[:：].*|发自我的.*)$/i;
const CLOSING_LINE =
  /^(?:(?:best|kind|warm)\s+regards|regards|best\s+wishes|best|sincerely|yours\s+(?:sincerely|faithfully|truly)|cheers|many\s+thanks|thanks(?:\s+(?:again|so\s+much|a\s+lot))?|thank\s+you(?:\s+(?:again|very\s+much))?|감사합니다|고맙습니다|수고하세요|좋은\s*하루\s*(?:되세요|보내세요)|此致|敬礼|祝好|谢谢|顺祝商祺|祝商祺)\s*[,.!~。！]*$/i;
const MAX_SIGNATURE_LINES = 6;

/** Cuts the signature: an explicit delimiter, or a closing line with only a few short lines after it. */
function withoutSignature(text: string): string {
  const lines = text.split(/\r?\n/);
  const delimiter = lines.findIndex((line) => SIGNATURE_DELIMITER.test(line.trim()));
  const kept = delimiter >= 0 ? lines.slice(0, delimiter) : lines;
  const first = kept.findIndex((line) => line.trim());
  for (let index = kept.length - 1; index > first; index--) {
    if (!CLOSING_LINE.test((kept[index] ?? "").trim())) continue;
    const after = kept.slice(index + 1).filter((line) => line.trim());
    if (after.length <= MAX_SIGNATURE_LINES && after.every((line) => line.trim().length <= 60)) {
      return kept.slice(0, index).join("\n");
    }
    break;
  }
  return kept.join("\n");
}

const URL = /\bhttps?:\/\/[^\s<>"'）)]*[^\s<>"'）).,;:!?。，]/gi;
/** Stands in for a link, so that its dots and question marks do not end a sentence. */
const LINK = "\u2039link\u203a";

interface Sentence {
  text: string;
  /** Index of the line the sentence sits on. */
  line: number;
}

function sentencesOf(text: string): Sentence[] {
  const out: Sentence[] = [];
  text.split(/\r?\n/).forEach((raw, line) => {
    for (const piece of raw.split(/(?<=[.!?])\s+|(?<=[。！？])/)) {
      const sentence = piece
        .replace(/^[\s>*•·▪◦-]+/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (sentence) out.push({ text: sentence, line });
    }
  });
  return out;
}

// ── Vocabulary ──────────────────────────────────────────────────────────────

/** A quote, by its own name. A link or a price only counts next to one of these. */
const QUOTE_WORD = /\b(?:quotes?|quotations?|estimates?)\b|견적|报价|估价/gi;
/** Also accepted as the thing an attachment statement hands over. */
const QUOTE_OR_PRICE_LIST =
  /\b(?:quotes?|quotations?|estimates?|pricing|price\s+(?:list|sheet)|rate\s+card)\b|견적|단가표|가격표|报价|估价|价格表/gi;
/** The customer's request for a quote is not the quote. Removed before a sentence is read. */
const REQUEST_PHRASE =
  /\b(?:quotes?|quotation|estimate|pricing|price)\s+(?:requests?|inquir(?:y|ies)|enquir(?:y|ies)|forms?)\b|\b(?:requests?|requesting|inquir(?:y|ing)|enquir(?:y|ing)|asking)\s+(?:for\s+|about\s+)?(?:an?\s+|the\s+|our\s+|your\s+)?(?:\w+\s+)?(?:quotes?|quotation|estimate|pricing|prices?)\b|\bRFQ\b|견적(?:서)?\s*(?:요청|문의|의뢰)(?!\s*(?:하신|주신|드린))|询价|报价(?:请求|申请|需求)/gi;
/** The attached file is FOR the quote (photos, drawings), it is not the quote. */
const MATERIAL_FOR_QUOTE =
  /\bfor\s+(?:the|your|our|an?|this|that)\s+(?:\w+\s+)?(?:quotes?|quotation|estimate)\b|견적(?:서)?\s*(?:용|관련|참고|에\s*필요|을\s*위|를\s*위)|报价(?:用|所需|相关|参考)/i;
/** Another deliverable named next to a file whose name says nothing. */
const OTHER_DELIVERABLE =
  /\b(?:proofs?|artwork|mock-?ups?|samples?|logos?|brochures?|catalog(?:ue)?s?|portfolio|invoices?|receipts?|contracts?|agreement|drawings?|photos\s+(?:of|from)|pictures\s+(?:of|from)|spec(?:ification)?\s+sheet)\b|시안|교정|샘플|로고|소개서|카탈로그|브로슈어|포트폴리오|세금계산서|영수증|계약서|도면|样稿|样品|画册|目录|发票|合同|设计稿|图纸/i;

const QUOTE_FILENAME = /quot|estimat|pricing|price|견적|단가|가격|报价|估价|价格|見積/i;
/** The customer's own request form, sent back, is not the quote. */
const REQUEST_FILENAME = /request|rfq|inquiry|enquiry|요청|의뢰|문의|询价/i;
const NOT_A_QUOTE_FILENAME =
  /logo|signature|proof|artwork|mock-?up|sample|brochure|catalog|portfolio|invoice|receipt|contract|agreement|로고|서명|시안|교정|샘플|소개서|카탈로그|브로슈어|포트폴리오|세금계산서|영수증|계약|样品|样稿|画册|目录|发票|合同|设计稿|签名/i;
const NEVER_A_DOCUMENT = /\.(?:ics|vcf|p7s|p7m|asc|sig)$|^(?:image|img)\d{3}\.(?:png|gif|jpe?g)$/i;

// One concrete amount: a currency symbol, an ISO code or a currency word must
// sit directly on the number.
const CODE = "(?:USD|EUR|GBP|KRW|JPY|CNY|RMB)";
const NUMBER = "\\d[\\d,]*(?:\\.\\d+)?";
const AMOUNT_SOURCE = [
  `(?:US|HK|CA|AU|NT|S)?[$€£¥₩￥]\\s?${NUMBER}(?:\\s?(?:k|만|천|万|千))?(?:\\s?${CODE})?`,
  `(?:${CODE}|人民币)\\s?${NUMBER}(?:\\s?(?:元|원))?`,
  `(?:${NUMBER}\\s?[억만천]\\s?){0,2}${NUMBER}\\s?[억만천]?\\s?(?:원|달러|유로|엔)`,
  `${NUMBER}\\s?[千万亿]?\\s?(?:元|块钱?|人民币)`,
  "[一二三四五六七八九十百千万两〇零]{1,9}(?:元|块钱?)",
  `${NUMBER}\\s?만(?=\\s?(?:에|으로|입니다|이고|이며|이에요|정도))`,
  `${NUMBER}\\s?(?:${CODE}|dollars?|euros?|pounds?|bucks|won|yuan)`,
].join("|");
const AMOUNT = new RegExp(`(?:${AMOUNT_SOURCE})(?![A-Za-z\\d])`, "gi");
const AMOUNT_AT_END = new RegExp(
  `(?:${AMOUNT_SOURCE})\\s*(?:(?:입니다|이에요|each|ea|/\\s?(?:ea|pc|unit|개|个))\\.?)?\\s*(?:[(（][^()（）]{0,24}[)）])?\\s*[|.。]?\\s*$`,
  "i",
);

// Delivery words. `now` hands something over in this mail; `later` promises it
// or says it is in progress; `soon` is a time word, which reads as "later" when
// it is the word nearest to the quote ("quote tomorrow").
type Cue = "attach" | "send" | "amount" | "link" | "later" | "soon";

const LATER_VERB_EN =
  "(?:send|sent|attach|provide|prepare|forward|share|e-?mail|follow|put\\s+together|draft|be\\s+in\\s+touch|revert|come\\s+back|get\\s+back|get|have|confirm|finali[sz]e|let\\s+you\\s+know|update|revise|work|price|quote|calculate|be\\s+ready|be\\s+with\\s+you|reach\\s+out)";
const CUES: ReadonlyArray<readonly [Cue, RegExp]> = [
  // English
  ["attach", /\b(?<!\byou\s)(?<!\byour\s)(?:attach(?:ed|ing|ments?)|enclos(?:ed|ing))\b/gi],
  [
    "send",
    /\bhere(?:'s|\s+is|\s+are|\s+you\s+go|\s+it\s+is|with)\b|\bplease\s+(?:find|see|review|check|have\s+a\s+look|take\s+a\s+look)\b|\b(?:see|is|are)\s+below\b|\bbelow\s+(?:is|are)\b|\bas\s+follows\b|\b(?<!\byou\s)(?<!\byou've\s)(?<!\byou\s+have\s)(?:sent|sending|sharing|e-?mailed|uploaded)\b/gi,
  ],
  [
    "later",
    new RegExp(
      `(?:\\b(?:will|shall|should|going\\s+to|gonna|aim(?:ing)?\\s+to|hop(?:e|ing)\\s+to|plan(?:ning)?\\s+to|try(?:ing)?\\s+to|needs?\\s+to|able\\s+to|want(?:ed)?\\s+to)|'ll)\\s+(?:\\w+\\s+){0,2}?${LATER_VERB_EN}\\b`,
      "gi",
    ),
  ],
  [
    "later",
    /\b(?:to\s+follow|coming\s+(?:soon|shortly|today|tomorrow|your\s+way|over|through|up|later|this|next|by)|on\s+(?:its|the)\s+way|under\s*way|working\s+on|preparing|putting\s+together|finali[sz]ing|reviewing|in\s+progress|in\s+the\s+works|not\s+yet|haven't|hasn't|have\s+not|has\s+not|still\s+(?:waiting|working|need|needs|finali[sz]ing|pending|to)|waiting\s+(?:on|for)\s+(?!you)|pending|calculating|recalculating|checking\s+(?:with|on|prices|costs)|looking\s+into|so\s+(?:that\s+)?(?:i|we)\s+can|in\s+order\s+to|to\s+(?:prepare|put\s+together|work\s+out|give\s+you|provide|send|finali[sz]e|draft|price|quote)|as\s+soon\s+as|once\s+(?:i|we|our|my|the)|when\s+(?:i|we|our)|after\s+(?:i|we|our)|until\s+(?:i|we)|before\s+(?:i|we)\s+can)\b/gi,
  ],
  [
    "soon",
    /\b(?:soon|shortly|tomorrow|tonight|later|asap|by\s+(?:end\s+of|eod|cob|close\s+of|tomorrow|next|the\s+end|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|(?:early|later|sometime|first\s+thing)\s+(?:this|next)\s+week|next\s+(?:week|month)|this\s+(?:afternoon|evening|week)|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day|within\s+(?:\w+\s+)?(?:hours?|days?)|in\s+(?:a\s+)?(?:few|couple|\d+)\s+(?:of\s+)?(?:hours?|days?|minutes?))\b/gi,
  ],
  // Korean. Present and past sending verbs are NOW; the same verbs with 겠 /
  // ㄹ게 / 예정 are LATER, and a LATER cue wins a tie.
  ["attach", /첨부|동봉/g],
  [
    "send",
    /(?:보내|송부|전달|발송|회신|안내|공유|제출|전송)\s*(?:해\s*|하여\s*)?(?:드립니다|드려요|드렸|드리며|드리오니|드리니|드리고|드림|합니다|했습니다|하였습니다|해요|했어요|하오니)|보냅니다|보냈습니다|보냈어요|보내요|(?<=견적(?:서)?(?:를|을)?\s?)(?:드립니다|드려요|드렸습니다|입니다|이에요)|올려\s*(?:두었|뒀|놓았|드렸|드립니다)|올립니다|(?:확인|검토|참고|참조)\s*(?:부탁|바랍니다|해\s*주세요|해\s*주시기)/g,
  ],
  [
    "later",
    /(?:보내|송부|전달|발송|안내|회신|연락|공유|제출|첨부|작성|준비|산출|산정|말씀|답변|전송)\s*(?:해\s*|하여\s*)?(?:드리|하|해\s*드리)?겠|(?<!부탁\s?)(?<!감사\s?)(?<!해\s?)(?<!맞춰\s?)드리겠|(?:(?<!해\s?)(?<!맞춰\s?)드릴|보낼|전달할|송부할|발송할|작성할|안내할|연락할|올릴|첨부할|회신할|공유할)\s*(?:게|께|예정|계획|테니|것)|(?:작성|준비|검토|산출|산정|계산|정리)\s*중|위해|위한|(?:드리|내|하|뽑으?)려면|아직|는\s*대로|(?:확정|결정|완료|준비|정리|산출)되면|나오면|끝나면|받으면|예정/g,
  ],
  [
    "soon",
    /곧|내일|모레|다음\s*주|이번\s*주\s*(?:중|안|내)|금일\s*중|오늘\s*(?:중|안|내|오후|저녁|밤)|추후|나중|잠시|조금만|빠른\s*시일|최대한\s*빨리/g,
  ],
  // Chinese
  ["attach", /附件|附档|附上|随附|随信|见附/g],
  [
    "send",
    /查收|请过目|查阅|查看|审阅|请确认|请参考|请参阅|供(?:您)?参考|已经?(?:发送?|发出|发至|发到|发给|上传|附|整理好)|发给您|发您|发送给您|发到您|传给您|发过去了|发出了|发了|奉上|呈上|如下/g,
  ],
  [
    "later",
    /(?:稍后|稍晚|晚些|晚点|明天|明早|后天|下周|本周内|今天(?:下午|晚上|内)|尽快|马上|回头|之后)[^，。；]{0,8}(?:发|报|给您|给你|提供|回复|答复|联系|出|整理|做好|算好)|(?<![现兹特])将(?:于|在|会|为您|给您|报价|把|尽快|稍后)|正在(?:核算|计算|整理|准备|制作|做|报)|准备中|核算中|尚未|还没|还未|再(?:发|报|给|回复|联系)|会(?:发|给|把|尽|再|回复|联系|报)|需要(?:一点|一些|几天|时间)|请(?:稍等|耐心等)|为了|以便|才能/g,
  ],
];

/** A promise that depends on the customer is a courtesy, not a delay. */
const DEPENDS_ON_CUSTOMER =
  /\b(?:if|should|in\s+case|once|when|after|unless)\s+(?:you|your|it's|it\s+is|that|this|there|everything|all|any(?:thing)?)\b|\bif\s+(?:needed|required|necessary|helpful|useful|preferred|it\s+helps)\b|\b(?:on|upon)\s+request\b|\blet\s+(?:me|us)\s+know\b|\bfeel\s+free\b|시면|신다면|실\s*경우|시는\s*경우|필요하면|如果|如有|如需|如您|若|需要的话/i;
/** A quote that is still to be firmed up is not the quote the customer waits for. */
const NOT_FINAL =
  /\b(?:not|isn't|aren't)\s+(?:yet\s+)?(?:the\s+|a\s+)?final\b|\bdrafts?\b|\bpreliminary\b|\bprovisional\b|\btentative\b|가견적|임시|초안|확정\s*(?:전|아님|이\s*아닙)|初步|暂定|草稿|不是最终|非最终/i;
/** "Valid until next Friday" is not a promise. */
const VALIDITY = /\bvalid(?:ity)?\b|\bgood\s+for\b|\bexpires?\b|유효|有效/i;

const QUESTION =
  /[?？]\s*$|(?:까요|나요|ㄴ가요|신가요|인가요|습니까|는지요|을지요)[.?]?\s*$|[吗呢][。?？]?\s*$/;
const AGAIN =
  /\bagain\b|\bre-?(?:send|sent|sending|attach\w*)\b|다시|재송부|재발송|재첨부|再次|重新/i;
const HISTORY =
  /\b(?:previous(?:ly)?|last\s+(?:week|month|year|time)|earlier|ago|yesterday)\b|지난|저번|작년|어제|예전|이전\s*(?:견적|금액|가격|주문)|上次|去年|昨天|之前(?:的|给|发|报)|以前的/i;

// Money that is not the price being quoted.
const OTHER_MONEY =
  /\b(?:deposits?|invoices?|invoiced|receipts?|payments?|paid|refunds?|refunded|balance|outstanding|overdue|owed?|credit\s+note|(?:previous|last|earlier)\s+order|minimum\s+order)\b|입금|계약금|선금|결제|청구|영수|환불|미수|잔금|세금계산서|지난\s*주문|定金|押金|订金|发票|付款|已付|退款|尾款|上一?笔订单/i;
const BUDGET = /\bbudgets?\b|예산|금액대|预算|价位/i;
/** A price someone else named: the customer's own figure, or another shop's. */
const SOMEONE_ELSES =
  /\byou\s+(?:said|mentioned|wrote|were\s+quoted|paid|got|have)\b|\bother\s+(?:shop|company|vendor|supplier|quote)s?\b|\bcompetitors?\b|\belsewhere\b|\bthey\s+(?:quoted|offered|charge)|\byou(?:'re|\s+are)?\s+(?:looking|hoping|wanting|expecting|planning)\b|\byou\s+(?:want|need|expect|can\s+spend|would\s+like)\b|다른\s*(?:업체|곳)|타\s*업체|(?:말씀하신|원하시는|생각하시는|희망하시는)\s*(?:금액|가격|예산|\d)|别家|其他(?:公司|厂家|家)|您说的|您提到的/i;
/** A price that was, not the price that is. */
const PAST_PRICE = /\b(?:was|were|charged|used\s+to|back\s+in)\b|이?었습니다|였습니다|였어요|했었/i;
const GUESS =
  /\b(?:ballpark|rough(?:ly)?|probably|maybe|guess|not\s+sure)\b|대충|아마|大概|不确定/i;
const CANNOT =
  /\b(?:can(?:'t|not)|unable|won't|isn't\s+possible|not\s+possible)\b|어렵|불가|힘들|无法|不能|做不了/i;
const RANGE = new RegExp(
  [
    `\\b(?:between|from|starting\\s+(?:at|from)|starts?\\s+(?:at|from)|as\\s+low\\s+as|up\\s+to|under|over|less\\s+than|more\\s+than|at\\s+least|or)\\s+(?:${AMOUNT_SOURCE})`,
    `\\d\\s*(?:[-–~∼〜]|\\bto\\b)\\s*(?:${AMOUNT_SOURCE})`,
    `(?:${AMOUNT_SOURCE})\\s*(?:부터|이상|이하|이내|미만|대(?![가-힣])|선|起|以内|以上|以下|左右)`,
  ].join("|"),
  "i",
);
const PRICE_WORD =
  /\b(?:quotes?|quotation|estimate|price[ds]?|pricing|costs?|total|subtotal|comes?\s+to|came\s+to|works?\s+out|each|apiece|per\s+\w+|we\s+can\s+do|can\s+offer|charge|rate|fee)\b|[:：=]\s?(?:US|HK|CA|AU)?[$€£¥₩￥]\s?\d|\b(?:is|are|be|it's|that's|for|at|of|to)\s+(?:only\s+|just\s+|about\s+|around\s+|approximately\s+)?(?:US|HK|CA|AU)?[$€£¥₩]|견적|단가|금액|가격|비용|합계|총|기준|[개매부장권]당|부가세|VAT|입니다|이며|이고|이에요|예요|됩니다|나옵니다|나와요|듭니다|들어갑니다|에\s*(?:해\s*드|가능|맞춰)|报价|估价|价格|价钱|费用|收费|单价|总价|合计|总计|共计|一共|总共|含税|优惠价|每[个件张份本套米]|元\s?[/每]|[是为]\s?(?:人民币|[¥￥])?\d/i;
const SHIPPING_ONLY = new RegExp(
  `\\b(?:shipping|delivery|postage|rush)\\s+(?:(?:fee|cost|charge)s?\\s+)?(?:is|are|will\\s+be|would\\s+be|comes?\\s+to|[:=])|(?:배송비|택배비|퀵비|运费|快递费)\\s*(?:는|은|가|이|[:：]|为|是)?\\s*(?:${AMOUNT_SOURCE})`,
  "i",
);
const PRICE_NOUN =
  /\b(?:prices?|pricing|costs?|amount|figures?|numbers)\b|금액|가격|단가|价格|金额/gi;

const LINK_POINTER =
  /\b(?:here|below|link|url|following|view|download|open|access|click|online|folder|portal|drive|uploaded|shared)\b|아래|링크|주소|다음|여기|온라인|드라이브|클라우드|以下|链接|网址|地址|点击|下方|这里|此处|在线|网盘|云盘/i;
const QUOTE_FORM =
  /\b(?:forms?|fill|submit|requests?|custom|contact|get\s+(?:an?|your)|instant|calculator|sign\s+up|register)\b|신청|양식|작성해|계산기|申请|填写|表格|获取/i;

const AUTO_REPLY =
  /\b(?:automatic\s+reply|auto(?:matic|mated)?[\s-]*(?:reply|response|responder)|out\s+of\s+(?:the\s+)?office|on\s+(?:annual\s+|parental\s+)?leave|away\s+from\s+(?:my|the)\s+(?:desk|office))\b|자동\s*(?:응답|회신|답장)|부재\s*중|휴가\s*중|自动回复|自動回覆|休假|外出中|不在办公室/i;
const FORWARD_SUBJECT = /^\s*(?:fwd?|fw|전달|转发)\s*[:：]/i;

// ── Reading one sentence ────────────────────────────────────────────────────

/** How far a delivery word may sit from the quote it speaks about. */
const MAX_CUE_GAP = 45;

interface Span {
  start: number;
  end: number;
}

function spans(text: string, pattern: RegExp): Span[] {
  return [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function gap(a: Span, b: Span): number {
  return Math.max(0, a.start - b.end, b.start - a.end);
}

interface Reading {
  text: string;
  line: number;
  /** The delivery word nearest to each mention of a quote. */
  quote: Cue[];
  /** Same, for a quote or a price list (what an attachment statement may name). */
  named: Cue[];
  cues: Set<Cue>;
  /** Names a quote at all (the customer's "quote request" aside). */
  mentions: boolean;
  question: boolean;
  /** A promise or delay about the quote that does not depend on the customer. */
  waits: boolean;
}

function nearest(text: string, nouns: RegExp, cues: Array<Span & { cue: Cue }>): Cue[] {
  const out: Cue[] = [];
  for (const noun of spans(text, nouns)) {
    let best: (Span & { cue: Cue }) | undefined;
    let distance = MAX_CUE_GAP + 1;
    for (const cue of cues) {
      const d = gap(noun, cue);
      const later = cue.cue === "later" || cue.cue === "soon";
      // A tie goes to the promise: the cautious reading.
      if (d < distance || (d === distance && later)) {
        best = cue;
        distance = d;
      }
    }
    if (best) out.push(best.cue);
  }
  return out;
}

function read({ text: raw, line }: Sentence): Reading {
  const text = raw.replace(REQUEST_PHRASE, " ");
  const validity = VALIDITY.test(text);
  const found = [
    ...CUES.flatMap(([cue, pattern]) => spans(text, pattern).map((span) => ({ ...span, cue }))),
    ...spans(text, AMOUNT).map((span) => ({ ...span, cue: "amount" as const })),
    ...spans(text, new RegExp(LINK, "g")).map((span) => ({ ...span, cue: "link" as const })),
  ].filter(({ cue }) => !(validity && (cue === "later" || cue === "soon")));
  const quote = nearest(text, QUOTE_WORD, found);
  const named = nearest(text, QUOTE_OR_PRICE_LIST, found);
  const cues = new Set(found.map(({ cue }) => cue));
  const promised =
    named.includes("later") ||
    named.includes("soon") ||
    // "I will confirm the price": a price that is still to come.
    (!cues.has("amount") && nearest(text, PRICE_NOUN, found).includes("later"));
  return {
    text,
    line,
    quote,
    named,
    cues,
    mentions: spans(text, QUOTE_OR_PRICE_LIST).length > 0,
    question: QUESTION.test(text),
    waits:
      (promised && !DEPENDS_ON_CUSTOMER.test(text)) ||
      (spans(text, QUOTE_OR_PRICE_LIST).length > 0 && NOT_FINAL.test(text)),
  };
}

// ── Evidence ────────────────────────────────────────────────────────────────

function header(part: Part, name: string): string {
  return part.headers?.find((entry) => entry.name?.toLowerCase() === name)?.value ?? "";
}

/** File names of real attachments: not images shown inside the body, not calendar or signature parts. */
function attachmentNames(message: gmail_v1.Schema$Message): string[] {
  return walk(message.payload, 0, [])
    .filter((part) => {
      const name = part.filename?.trim();
      if (!name || NEVER_A_DOCUMENT.test(name)) return false;
      const disposition = header(part, "content-disposition").trim().toLowerCase();
      if (disposition.startsWith("inline")) return false;
      const image = part.mimeType?.toLowerCase().startsWith("image/");
      return !(image && header(part, "content-id") && !disposition.startsWith("attachment"));
    })
    .map((part) => part.filename?.trim() ?? "");
}

function attachmentEvidence(readings: readonly Reading[], names: readonly string[]): boolean {
  const handsOver = (cue: Cue) => cue === "attach" || cue === "send";
  const now = readings.filter(
    ({ text, question, named }) =>
      !question &&
      !named.includes("later") &&
      !named.includes("soon") &&
      (!HISTORY.test(text) || AGAIN.test(text)),
  );
  // The file says it is a quote: any sentence that hands something over will do.
  if (
    names.some((name) => QUOTE_FILENAME.test(name) && !REQUEST_FILENAME.test(name)) &&
    now.some(({ cues, mentions }) => cues.has("attach") || cues.has("send") || mentions)
  ) {
    return true;
  }
  // The file name says nothing: the sentence itself must hand over the quote.
  return (
    names.some(
      (name) =>
        !QUOTE_FILENAME.test(name) &&
        !REQUEST_FILENAME.test(name) &&
        !NOT_A_QUOTE_FILENAME.test(name),
    ) &&
    now.some(
      ({ text, named }) =>
        named.some(handsOver) && !MATERIAL_FOR_QUOTE.test(text) && !OTHER_DELIVERABLE.test(text),
    )
  );
}

function statesPrice({ text, cues, question, quote }: Reading, table: boolean): boolean {
  if (!cues.has("amount") || question) return false;
  if (OTHER_MONEY.test(text) || BUDGET.test(text) || HISTORY.test(text)) return false;
  if (SOMEONE_ELSES.test(text) || PAST_PRICE.test(text)) return false;
  if (RANGE.test(text) || GUESS.test(text) || CANNOT.test(text)) return false;
  if (quote.includes("later") || quote.includes("soon")) return false;
  if (table) return true;
  if (cues.has("later")) return false;
  if (SHIPPING_ONLY.test(text) && spans(text, AMOUNT).length === 1) return false;
  return PRICE_WORD.test(text);
}

const COLUMN_SEPARATOR = /\t| {2,}|\||[:：=]|\s[-–—/]\s|[.·…]{3,}/;
const AMOUNT_AT_START = new RegExp(`^(?:${AMOUNT_SOURCE})(?![A-Za-z\\d])`, "i");

/** A row of a price table: a short line with an amount at either end, or set off in a column. */
function isPriceRow(raw: string): boolean {
  const line = raw.replace(/^[\s>*•·▪◦|-]+/, "").trim();
  if (!line || line.length > 120) return false;
  if (!AMOUNT_AT_END.test(line) && !AMOUNT_AT_START.test(line) && !COLUMN_SEPARATOR.test(raw)) {
    return false;
  }
  return statesPrice(read({ text: line.replace(/\s+/g, " "), line: 0 }), true);
}

function priceEvidence(text: string, readings: readonly Reading[]): boolean {
  if (readings.some((reading) => statesPrice(reading, false))) return true;
  return text.split(/\r?\n/).filter(isPriceRow).length >= 2;
}

function linkEvidence(readings: readonly Reading[]): boolean {
  const ready = ({ text, quote, named, question, mentions }: Reading) =>
    mentions &&
    !question &&
    ![...quote, ...named].some((cue) => cue === "later" || cue === "soon") &&
    !QUOTE_FORM.test(text) &&
    !HISTORY.test(text) &&
    !CANNOT.test(text);
  const strict = (reading: Reading) => spans(reading.text, QUOTE_WORD).length > 0 && ready(reading);
  return readings.some((reading, index) => {
    const previous = readings[index - 1];
    const next = readings[index + 1];
    if (reading.cues.has("link")) {
      // The sentence names the quote and carries the link...
      if (strict(reading)) return reading.quote.includes("link") || LINK_POINTER.test(reading.text);
      // ...or points at the link ("view it here: ...") right after one that does.
      return (
        previous !== undefined &&
        strict(previous) &&
        !reading.question &&
        !reading.waits &&
        !QUOTE_FORM.test(reading.text) &&
        LINK_POINTER.test(reading.text)
      );
    }
    // "You can view your quote here:" with the link alone on the next line.
    return (
      strict(reading) &&
      LINK_POINTER.test(reading.text) &&
      next !== undefined &&
      next.line > reading.line &&
      next.text.replace(/[\s<>()[\]]/g, "") === LINK
    );
  });
}

export type QuoteDeliveryEvidence = "attachment" | "price" | "link";

/**
 * Why this reply counts as delivering a quote, or null when it does not (or
 * when it is unclear, which is treated the same).
 */
export function quoteDeliveryEvidence(
  message: gmail_v1.Schema$Message,
): QuoteDeliveryEvidence | null {
  const subject =
    message.payload?.headers?.find((entry) => entry.name?.toLowerCase() === "subject")?.value ?? "";
  if (FORWARD_SUBJECT.test(subject) || AUTO_REPLY.test(subject)) return null;
  const text = withoutSignature(composedText(message)).replace(URL, ` ${LINK} `);
  if (!text.trim() || AUTO_REPLY.test(text)) return null;
  const readings = sentencesOf(text).map(read);
  // A promise about the quote keeps the customer waiting, whatever else is here.
  if (readings.some(({ waits }) => waits)) return null;
  if (attachmentEvidence(readings, attachmentNames(message))) return "attachment";
  if (priceEvidence(text, readings)) return "price";
  return linkEvidence(readings) ? "link" : null;
}

/**
 * True only when the newly written text of this reply hands over a quote: as
 * an attachment, as a stated price, or as a link.
 */
export function deliversQuote(message: gmail_v1.Schema$Message): boolean {
  return quoteDeliveryEvidence(message) !== null;
}
