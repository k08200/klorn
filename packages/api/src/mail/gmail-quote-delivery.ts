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
 * The rule: a reply delivers only if it states THIS customer's price for THIS
 * job (or attaches or links that document) and leaves no open condition.
 * Removing a customer who is still waiting is the one error that matters, so
 * anything in doubt returns false, which keeps the request on Today.
 *
 * What is read: the body proper. Not the quoted original (reply headers in any
 * language, ">" lines, mail-header blocks), not the signature (below "-- ",
 * below a closing line, or the short trailing block that starts at a name-like
 * line: name, company, phone, links, taglines), not a forward or auto-reply.
 *
 * Open conditions. Any one keeps the customer, whatever else the reply holds:
 *   - a promise or work in progress about the quote or the price. Each sentence
 *     that names a quote ("quote", "estimate", "견적", "报价"; the customer's
 *     "quote request" does not count) is tied to its nearest delivery word:
 *     NOW ("attached", "here is", "sent", "보내드립니다", "송부드립니다",
 *     "发给您", an amount, a link) or LATER ("will send", "to follow",
 *     "tomorrow", "보내드리겠습니다", "드릴게요", "예정", "稍后", "等…后").
 *     The Korean tense pair is decided here on purpose: "견적서 보내드립니다"
 *     is NOW, "견적서 보내드리겠습니다" is LATER, whatever is attached.
 *     A promise that depends on the customer is a courtesy only when it is
 *     about a change or going ahead ("if you want a different size we will
 *     update the quote"); "once you confirm the quantity I will send the quote"
 *     is a delay;
 *   - a promise with the object left out ("I'll send it tonight", "I still
 *     have to price it up");
 *   - a figure or quote that is not final (draft, ballpark, rough, "final
 *     after the site visit", "대략", "初步");
 *   - something the customer still has to send or decide (sizes, artwork,
 *     quantity), asked as a question or stated ("I'd need to see the logo").
 *   - the customer's own quote not being ready ("yours is still being
 *     prepared", "아직입니다", "还在整理");
 *   - a retraction ("that quote was another customer's, please ignore it",
 *     "잘못 보낸", "发错了"), unless the same reply then states the correct
 *     price in a sentence of its own;
 *   - a reply that announces inline answers ("answers below in caps"): the
 *     customer's own lines then stand in the body without quote marks.
 *
 * Evidence, any one of which delivers when no condition is open:
 *   - attachment: a NOW sentence about the quote and a real attachment. The
 *     file check is a denylist: any file not named as something else counts (not an
 *     image shown inside the body, not a logo, proof, brochure, invoice, price
 *     list, terms, a supplier's quote or the customer's own request form). The
 *     file name does not have to name a quote ("scan0012.pdf", "IMG_1234.jpg");
 *     when it does, any NOW sentence or plain mention of the quote is enough.
 *   - price (only for a user QUOTE_PRICE_EVIDENCE_ENABLED is open to; OFF by
 *     default): an amount stated as the shop's own price for the job in a
 *     declarative sentence, in a reply that promises nothing later (any
 *     "will send / get back / 明天答复 / 다시 연락" in the reply vetoes price
 *     evidence, whatever it is about) and names no other party as the one who
 *     gave or holds the figure ("your budget", "they quoted", "X给的价格").
 *     A price sentence that speaks of the customer (you / your / 고객님 / 您)
 *     never counts, except one that only says "your quote is $690", nor a
 *     price followed by more than one further sentence that is not a closing
 *     line.
 *     Not a question, budget, range, guess, deposit / invoice / refund, past or
 *     expired price, someone else's price, an hourly or unit rate without a
 *     total or the customer's quantity, or a side fee (setup, design, sample,
 *     shipping) without a total.
 *   - price table: two or more lines that each carry an amount.
 *   - link: a NOW sentence about the quote that carries a link or points at
 *     the link right below it. Not a request form, not a general price page.
 *
 * Known limits (all keep the customer, except the last):
 *   - a quote attached with no statement at all; a quote sent in another
 *     channel; a price without a currency; a partial delivery (one quote
 *     attached, another promised); non-UTF-8 or very large text parts;
 *   - customer text pasted into the reply with no header and no ">" marks, or
 *     answered inline, cannot be told from the shop's own words. A price the
 *     customer wrote there can read as the shop's. Example: "Got it, thanks."
 *     and then, with no header, the customer's "The quote I got from PrintCo
 *     is $380".
 */

import type { gmail_v1 } from "googleapis";
import { featureOpenTo } from "../config.js";
import { htmlToPlainText } from "./email-text.js";
import { mainRuleDelivers } from "./gmail-quote-delivery-main-rule.js";

/**
 * Everything this module adds to what main did ships dark, behind two flags,
 * each OFF by default, cohort-capable (`cohort` + ROLLOUT_COHORT_USER_IDS) and
 * read per call:
 *   - QUOTE_EVIDENCE_V2_ENABLED: an attachment whose name does not name a
 *     quote, a wider range of "here is the quote" statements, and link
 *     evidence;
 *   - QUOTE_PRICE_EVIDENCE_ENABLED: a price stated in the body.
 * With both unset the result is main's own (gmail-quote-delivery-main-rule.ts),
 * in both directions: nothing more is removed and nothing more is kept. The
 * one exception keeps a customer: an HTML-only body that the bounded
 * extraction may have read differently from main. A reply the reworked rules
 * would have delivered and main does not is counted in the log, once per sent
 * message and process, with no mail data.
 */
export const QUOTE_EVIDENCE_V2_FLAG = "QUOTE_EVIDENCE_V2_ENABLED";
export const QUOTE_PRICE_EVIDENCE_FLAG = "QUOTE_PRICE_EVIDENCE_ENABLED";

function openTo(flag: string, userId: string | undefined): boolean {
  return userId !== undefined && featureOpenTo(userId, [flag]);
}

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
// header in any language (a line that ends in a colon and carries "wrote" /
// "작성" / "写道", an address in angle brackets, or a date or a time), a
// separator naming the original or forwarded mail, or a mail-header block
// (also when a client wrote it as "*From:*").
const TEXT_QUOTE_BOUNDARY =
  /^[ \t]*(?:>|.{0,200}\b(?:wrote|writes)\s*:\s*$|.{0,200}(?:작성|쓴\s*(?:글|메시지))(?:함|했습니다)?\s*[:：]\s*$|.{0,200}写道\s*[:：]\s*$|.{0,200}<[^<>\s@]+@[^<>\s]+>.{0,100}[:：]\s*$|.{0,120}(?:\d{1,4}[./-]\s?\d{1,2}[./-]\s?\d{1,4}|\d{1,2}:\d{2}).{0,120}[:：]\s*$|[-_=]{2,}.{0,40}(?:Original|Forwarded|원본|원문|전달|原始|转发|原邮件)|_{5,}\s*$|[*_]{0,2}(?:From|Sent|보낸\s*사람|보낸\s*날짜|发件人|发送时间|寄件者)[*_]{0,2}\s*[:：])/im;
// Bounded repeats: an unbounded [^>]* made this quadratic on a long run of
// unclosed tags (6.3 s on a 190 KB body).
const HTML_QUOTE_BOUNDARY =
  /<(?:div|blockquote)\b[^>]{0,300}?class\s*=\s*["'][^"']{0,200}?\b(?:gmail_quote|gmail_attr|gmail_extra)\b|<blockquote\b|\bid\s*=\s*["'](?:divRplyFwdMsg|appendonsend|mail-editor-reference-message-container)["']/i;
/** HTML is several times longer than its text; past this the rest is ignored. */
const MAX_HTML_CHARS = 120_000;

/** Case-insensitive, as the boundary patterns are. */
const GMAIL_QUOTE_CLASS = /gmail_(?:quote|attr|extra)/i;

/**
 * The text of the message's own body part, quoted history included (HTML is
 * cut at its quote marker). `exact` is false when the bounded HTML handling may
 * have read something other than an unbounded one would: the markup was longer
 * than the cap, or a Gmail quote class stands before the point the bounded
 * pattern cut at (an attribute longer than its repeats allow).
 */
function readBody(message: gmail_v1.Schema$Message): { text: string; exact: boolean } {
  const parts = walk(message.payload, 0, []).filter((part) => !part.filename);
  const plain = parts.find((part) => part.mimeType?.toLowerCase() === "text/plain");
  const html = parts.find((part) => part.mimeType?.toLowerCase() === "text/html");
  let text = decodeText(plain);
  let exact = true;
  if (!text.trim()) {
    const whole = decodeText(html);
    const markup = whole.slice(0, MAX_HTML_CHARS);
    const cut = markup.search(HTML_QUOTE_BOUNDARY);
    const marked = whole.search(GMAIL_QUOTE_CLASS);
    exact = whole.length <= MAX_HTML_CHARS && (marked < 0 || (cut >= 0 && cut <= marked));
    text = htmlToPlainText(cut >= 0 ? markup.slice(0, cut) : markup);
  }
  return { text: text.slice(0, MAX_TEXT_CHARS), exact };
}

function bodyText(message: gmail_v1.Schema$Message): string {
  return readBody(message).text.replace(/[’‘]/g, "'");
}

/** The newly written text of a message; quoted history below a reply boundary is cut. */
export function composedText(message: gmail_v1.Schema$Message): string {
  return (bodyText(message).split(TEXT_QUOTE_BOUNDARY, 1)[0] ?? "").trim();
}

// ── Text preparation ────────────────────────────────────────────────────────

const SIGNATURE_DELIMITER =
  /^(?:--\s*|sent from (?:my|the)\b.*|get outlook for\b.*|.*에서 보냄\.?|보낸 기기\s*[:：].*|发自我的.*)$/i;
const CLOSING_LINE =
  /^(?:(?:best|kind|warm)\s+regards|regards|best\s+wishes|best|sincerely|yours\s+(?:sincerely|faithfully|truly)|cheers|many\s+thanks|thanks(?:\s+(?:again|so\s+much|a\s+lot))?|thank\s+you(?:\s+(?:again|very\s+much))?|감사합니다|고맙습니다|수고하세요|좋은\s*하루\s*(?:되세요|보내세요)|此致|敬礼|祝好|谢谢|顺祝商祺|祝商祺)\s*[,.!~。！]*$/i;
const MAX_SIGNATURE_LINES = 6;
const MAX_SIGNATURE_LINE_CHARS = 60;

/**
 * Cuts the signature, so that nothing in it can count as evidence: everything
 * below an explicit delimiter, below a closing line, or from a name-like line
 * that starts a short trailing block (name, company, phone, links, taglines).
 * A block holding a price table is body, not signature.
 */
function withoutSignature(text: string, isName: (line: string) => boolean): string {
  const all = text.split(/\r?\n/);
  const delimiter = all.findIndex((line) => SIGNATURE_DELIMITER.test(line.trim()));
  const lines = delimiter >= 0 ? all.slice(0, delimiter) : all;
  while (lines.length && !(lines[lines.length - 1] ?? "").trim()) lines.pop();
  const first = lines.findIndex((line) => line.trim());
  const trailing = (from: number) => {
    const block = lines.slice(from).filter((line) => line.trim());
    return (
      block.length <= MAX_SIGNATURE_LINES &&
      block.every((line) => line.trim().length <= MAX_SIGNATURE_LINE_CHARS) &&
      block.filter((line) => spans(line, AMOUNT).length > 0).length < 2
    );
  };
  for (
    let index = Math.max(first + 1, lines.length - MAX_SIGNATURE_LINES - 1);
    index < lines.length;
    index++
  ) {
    const line = (lines[index] ?? "").trim();
    if (!line) continue;
    if (CLOSING_LINE.test(line) && trailing(index + 1)) return lines.slice(0, index).join("\n");
    const previous = (lines[index - 1] ?? "").trim();
    if ((!previous || /[.!?。！？~다요]$/.test(previous)) && isName(line) && trailing(index + 1)) {
      return lines.slice(0, index).join("\n");
    }
  }
  return lines.join("\n");
}

// Traditional Chinese is read through the Simplified vocabulary.
const TRADITIONAL =
  "報價請單過發給閱預費總計個張會將後確認數規設樣圖紙聯訂貨運稅萬塊錢參見隨檔還沒傳鏈連結點擊網這裡詢問嗎謝條雙題選項裝據轉廠們經辦資僅內對時間與為製產幣寬長開關東車門電話號務員實際現來於處買賣寫說讓應該煩幫樓層廣質顏種類較換補訊郵檢驗準備盡馬頭約體細節範圍區圓";
const SIMPLIFIED =
  "报价请单过发给阅预费总计个张会将后确认数规设样图纸联订货运税万块钱参见随档还没传链连结点击网这里询问吗谢条双题选项装据转厂们经办资仅内对时间与为制产币宽长开关东车门电话号务员实际现来于处买卖写说让应该烦帮楼层广质颜种类较换补讯邮检验准备尽马头约体细节范围区圆";
const TO_SIMPLIFIED = new Map(
  [...TRADITIONAL].map((char, index) => [char, [...SIMPLIFIED][index] ?? char]),
);
function simplified(text: string): string {
  return text.replace(/[\u4e00-\u9fff]/g, (char) => TO_SIMPLIFIED.get(char) ?? char);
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
/** The customer's request for a quote is not the quote. Removed before a sentence is read. */
const REQUEST_PHRASE =
  /\b(?:quotes?|quotation|estimate|pricing|price)\s+(?:requests?|inquir(?:y|ies)|enquir(?:y|ies)|forms?)\b|\b(?:requests?|requesting|inquir(?:y|ing)|enquir(?:y|ing)|asking)\s+(?:for\s+|about\s+)?(?:an?\s+|the\s+|our\s+|your\s+)?(?:\w+\s+)?(?:quotes?|quotation|estimate|pricing|prices?)\b|\bRFQ\b|견적(?:서)?\s*(?:요청|문의|의뢰)(?!\s*(?:하신|주신|드린))|询价|报价(?:请求|申请|需求)/gi;
/** The attached file is FOR the quote (photos, drawings), it is not the quote. */
const MATERIAL_FOR_QUOTE =
  /\bfor\s+(?:the|your|our|an?|this|that)\s+(?:\w+\s+)?(?:quotes?|quotation|estimate)\b|견적(?:서)?\s*(?:용|관련|참고|에\s*필요|을\s*위|를\s*위)|报价(?:用|所需|相关|参考)/i;
/** Another deliverable named next to a file whose name says nothing. */
const OTHER_DELIVERABLE =
  /\b(?:proofs?|artwork|mock-?ups?|samples?|logos?|brochures?|catalog(?:ue)?s?|portfolio|invoices?|receipts?|contracts?|agreement|drawings?|photos\s+(?:of|from)|pictures\s+(?:of|from)|spec(?:ification)?\s+sheet)\b|시안|교정|샘플|로고|소개서|카탈로그|브로슈어|포트폴리오|세금계산서|영수증|계약서|도면|样稿|样品|画册|目录|发票|合同|设计稿|图纸/i;

const QUOTE_FILENAME = /quot|estimat|견적|报价|報價|估价|見積/i;
/** A blank form or template for the customer to fill in. */
const FORM_FILENAME = /(?<![a-z])forms?(?![a-z])|template|양식|서식|템플릿|申请表|表格|模板/i;
/** The customer's own request form, sent back, is not the quote. */
const REQUEST_FILENAME =
  /request|rfq|inquiry|enquiry|요청|의뢰|문의|询价|supplier|vendor|거래처|供应商/i;
const NOT_A_QUOTE_FILENAME =
  /price\s*-?_?list|pricing|rate\s*-?_?card|terms|conditions|w-?9|nda|tax|photo|(?<![a-z])art(?![a-z])|단가표|가격표|价格表|價目|约款|약관|logo|signature|proof|artwork|mock-?up|sample|brochure|catalog|portfolio|invoice|receipt|contract|agreement|로고|서명|시안|교정|샘플|소개서|카탈로그|브로슈어|포트폴리오|세금계산서|영수증|계약|样品|样稿|画册|目录|发票|合同|设计稿|签名/i;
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
  // A number with no currency, only where the words around it leave no doubt.
  `${NUMBER}(?=\\s+(?:each|apiece|all\\s+in|all-in|even|in\\s+total|total|altogether)\\b)`,
  `(?<=\\b(?:comes?\\s+(?:out\\s+)?to|came\\s+(?:out\\s+)?to|works?\\s+out\\s+(?:to|at)|total\\s+(?:is|of|comes\\s+to))\\s)${NUMBER}`,
  `${NUMBER}(?=\\s?에\\s*(?:해\\s*드|맞춰\\s*드|가능))`,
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
  "(?:send|sent|attach|review|provide|prepare|forward|share|e-?mail|follow|put\\s+together|draft|be\\s+in\\s+touch|revert|come\\s+back|get\\s+back|get|have|confirm|finali[sz]e|let\\s+you\\s+know|update|revise|work|price|quote|calculate|be\\s+ready|be\\s+with\\s+you|reach\\s+out)";
const CUES: ReadonlyArray<readonly [Cue, RegExp]> = [
  // English
  ["attach", /\b(?<!\byou\s)(?<!\byour\s)(?:attach(?:ed|ing|ments?)|enclos(?:ed|ing))\b/gi],
  [
    "send",
    /\bhere(?:'s|\s+is|\s+are|\s+you\s+go|\s+it\s+is|with)\b|\bplease\s+(?:find|see|review|check|have\s+a\s+look|take\s+a\s+look)\b|\blooking\s+at\b|\b(?:see|is|are)\s+below\b|\bbelow\s+(?:is|are)\b|\bas\s+follows\b|\b(?<!\byou\s)(?<!\byou've\s)(?<!\byou\s+have\s)(?:sent|sending|sharing|e-?mailed|uploaded)\b/gi,
  ],
  [
    "later",
    new RegExp(
      `(?:\\b(?:will|shall|should|going\\s+to|gonna|aim(?:ing)?\\s+to|hop(?:e|ing)\\s+to|plan(?:ning)?\\s+to|try(?:ing)?\\s+to|needs?\\s+to|able\\s+to|want(?:ed)?\\s+to)|'ll)\\s+(?:\\w+\\s+){0,4}?${LATER_VERB_EN}\\b`,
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
    /(?:稍后|稍晚|晚些|晚点|明天|明早|后天|下周|本周内|今天(?:下午|晚上|内)|尽快|马上|回头|之后)[^，。；]{0,8}(?:发|报|给您|给你|提供|回复|答复|联系|出|整理|做好|算好)|(?<![现兹特])将(?:于|在|会|为您|给您|报价|把|尽快|稍后)|正在(?:核算|计算|整理|准备|制作|做|报)|准备中|核算中|尚未|还没|还未|再(?:发|寄|传|报|给|回复|联系)|会(?:发|寄|给|把|尽|再|回复|联系|报)|(?:整理|算|做|核)好(?:后|再|了再)|需要(?:一点|一些|几天|时间)|请(?:稍等|耐心等)|为了|以便|才能|等[^，。；]{0,12}(?:后|再|了)/g,
  ],
];

/**
 * A promise that depends on the customer is a courtesy only when it is about a
 * change to a quote already given ("if you want a different size we will
 * update the quote") or about going ahead ("once you approve we will start").
 * "Once you confirm the quantity I will send the quote" is a delay.
 */
const DEPENDS_ON_CUSTOMER =
  /\b(?:if|should|in\s+case|once|when|after|unless)\s+(?:you|your|it's|it\s+is|that|this|there|everything|all|any(?:thing)?)\b|\bif\s+(?:needed|required|necessary|helpful|useful|preferred|it\s+helps)\b|\b(?:on|upon)\s+request\b|\blet\s+(?:me|us)\s+know\b|\bfeel\s+free\b|시면|신다면|실\s*경우|시는\s*경우|필요하면|如果|如有|如需|如您|若|需要的话/i;
const CHANGE_OR_GO_AHEAD =
  /\b(?:updat\w+|revis\w+|chang\w+|adjust\w*|amend\w*|different|another|again|re-?send|approv\w+|accept\w*|go\s+ahead|proceed|happy\s+with|sign\s+off|questions?)\b|다시|수정|변경|조정|승인|진행|문의|궁금|重新|修改|调整|变更|更新|同意|接受|疑问|问题/i;
/** With a time word ("next week", "明天", "내일"), these make a promise whatever the object. */
const ANSWER_VERB =
  /\b(?:send|sending|quote|proposal|answer|reply|respond|confirm|check|call|e-?mail|update)\b|보내|드리|답변|회신|연락|확인|안내|答复|回复|回覆|报|发|联系|确认|问/i;
/** A promise with the object left out: "I'll send it tonight", "I'll need to requote". */
const PROMISE_WITHOUT_NOUN =
  /(?:\b(?:will|shall|going\s+to)|'ll)\s+(?:\w+\s+){0,3}?(?:send|e-?mail|forward|get|have|do|sort|finish|prepare)\s+(?:it|yours|that|this|one|them)\b|\bre-?quot(?:e|ing)\b|\byours\s+will\b|\b(?:have|has|need|needs|got|yet)\s+to\s+(?:price|cost|quote|work\s+out|calculate|figure)\b|\bprice\s+(?:it|this|that|them)?\s?up\b|\b(?:can|could|to)\s+price\s+(?:it|this|that|the|your)\b|\bget\s+(?:you\s+)?(?:an?|the|some)\s+(?:price|prices|number|numbers|figure|figures)\b|\b(?:haven't|not)\s+(?:yet\s+)?(?:priced|costed|quoted)\b|\blet\s+me\s+(?:see|check|look|work)\b|\bbefore\s+(?:i|we)\s+can\s+(?:tell|give|quote|price|say|confirm|send)\b|\b(?:get|come)\s+back\s+to\s+you\b|\bbe\s+in\s+touch\b|\bsee\s+what\s+(?:we|i)\s+can\s+do\b|다시\s*(?:계산|확인|산출|작성|정리)[^.!?\n]{0,10}(?:드릴게|드리겠|할게|하겠|보낼게|보내겠)|다시\s*연락\s*(?:드리|하|주)|回头|再(?:联系|回复|答复)您|重新(?:算|核算|计算|报)|\b(?:still\s+waiting|waiting\s+to\s+hear|waiting\s+(?:on|for)\s+(?:my|our|the|a)\b)|(?:\bwill|'ll)\s+(?:\w+\s+)?(?:update\s+you|get\s+back\s+to\s+you|come\s+back\s+to\s+you|be\s+in\s+touch|let\s+you\s+know|follow\s+up)\b|계산해\s*(?:드릴|드리겠|보고|볼)|확인\s*(?:해\s*보고|후)\s*(?:다시\s*)?(?:연락|회신|말씀|안내)\s*(?:드리겠|드릴게|하겠|할게)|알아보고|看一下|算一下|核算一下|确认一下再/i;
/** A figure or a quote that is still to be firmed up is not the quote the customer waits for. */
const NOT_FINAL =
  /\b(?:not|isn't|aren't)\s+(?:yet\s+)?(?:the\s+|a\s+)?final\b|\bdrafts?\b|\bpreliminary\b|\bprovisional\b|\btentative\b|\bballpark\b|\brough(?:ly)?\b|\bfinal\s+(?:\w+\s+){0,2}?(?:after|once|when|pending|to\s+follow)\b|\bsubject\s+to\s+(?:an?\s+)?(?:site|survey|measure|confirmation|final)|\bpending\b|가견적|임시|초안|대략|대충|확정\s*(?:전|아님|이\s*아닙)|정확(?:한|히)[^.!?\n]{0,12}(?:후|해야|나옵|드리)|初步|暂定|草稿|大概|大约|不是最终|非最终|不是我们(?:给您)?的(?:报价|价格)|具体(?:报价|价格|金额)?[^，。]{0,10}(?:后|再|等)/i;
/** "Attached is the final quote, replacing the draft": the draft is not this one. */
const IS_FINAL =
  /(?<!\bnot\s)(?<!\bnot\s(?:the|a)\s)\bfinal\s+(?:quotes?|quotation|estimate|version|price|numbers?)\b|최종\s*견적|最终报价/i;
/**
 * The reply takes something back, or says the customer's own quote is not
 * there yet: "that quote was another customer's, please ignore it", "sent by
 * mistake", "yours is still being prepared". Whatever price or file it also
 * names is not this customer's quote.
 */
const RETRACTS =
  /\b(?:ignore|disregard|by\s+mistake|in\s+error|my\s+mistake|mistakenly|accidentally|wrong\s+(?:quote|file|attachment|customer|client|person|email|e-mail|thread|size|numbers?|amount|price|quantit(?:y|ies))|meant\s+for|not\s+(?:meant\s+)?for\s+you|not\s+yours)\b|잘못\s*(?:보낸|보냈|보내|간|갔|전송|발송|첨부|전달|나간|들어간)|무시|착오|실수로|发错|错发|误发|寄错|弄错|搞错|忽略|作废|不是您的|不是给您的/i;
const NOT_READY =
  /\b(?:(?:not|isn't|aren't)\s+(?:quite\s+)?ready|(?:isn't|aren't|not)\s+(?:\w+\s+){0,4}yet|check\s+(?:back|here)\s+later|still\s+being\s+\w+|still\s+(?:in\s+progress|working|preparing))\b|아직\s*(?:입니다|이에요|예요|안|못|준비|작성|진행|정리|산출|나오)|준비\s*되지\s*않|还在(?:做|准备|整理|核算|算|出)|还没(?:好|做|出|算|整理)|尚未(?:完成|出)/i;
/** The shop answers between the customer's own lines, which then carry no quote marks. */
const ANSWERS_INLINE =
  /\b(?:answers?|repl(?:y|ies)|responses?|comments?|notes?)\s+(?:are\s+|is\s+)?(?:below|inline|in\s+(?:caps|capitals|red|blue|green|bold|italics|line))\b|\b(?:see|my)\s+(?:answers?|repl(?:y|ies)|responses?|comments?)\s+(?:below|inline|in\s+\w+)\b|\binline\b|(?:아래|본문|사이)에?\s*(?:\S+\s*){0,3}답변|(?:빨간|파란|굵은)\s*(?:색|글씨)|回复见下|见下方回复|逐条回复|红字|蓝字|在您的问题(?:后|下)/i;
/** "Valid until next Friday" is not a promise. */
const VALIDITY = /\bvalid(?:ity)?\b|\bgood\s+for\b|\bexpires?\b|유효|有效/i;

// What a shop needs from the customer before it can price a job.
const SPEC_EN =
  "(?:sizes?|dimensions?|measurements?|quantit(?:y|ies)|how\\s+many|colou?rs?|materials?|paper|stock|finish|art(?:work)?|logo|files?|drawings?|specs?|details|headcount|deadline|address|location|photos?|pictures?)";
const SPEC_KO =
  "(?:사이즈|크기|규격|치수|수량|몇\\s*(?:개|부|매|장|명)|색상|컬러|재질|용지|시안|원본|도면|로고|원고|사양|납기|일정|주소|인원)";
const SPEC_ZH =
  "(?:数量|尺寸|规格|大小|颜色|材质|材料|文件|图纸|设计稿|logo|地址|交期|多少[个件张份本套条])";
/** The reply asks the customer for something the price depends on. */
const NEEDS_FROM_CUSTOMER = new RegExp(
  [
    `\\b(?:send|share|confirm|tell\\s+me|let\\s+me\\s+know|provide|give\\s+me|get\\s+me|need|measure|pick|choose|decide\\s+on|advise)\\s+(?:me\\s+|us\\s+|over\\s+)?(?:the\\s+|your\\s+|an?\\s+|what\\s+|which\\s+)?(?:\\w+\\s+){0,2}?${SPEC_EN}\\b`,
    "\\bdepends\\s+on\\b",
    "\\b(?:need|have)\\s+to\\s+(?:see|measure|look\\s+at|visit|check)\\b",
    `${SPEC_KO}[^.!?\\n]{0,20}(?:알려\\s*주|보내\\s*주|말씀\\s*(?:해\\s*)?주|확인\\s*(?:해\\s*)?주|필요|있어야|확인해야|받아야|받아\\s*봐야|봐야|주시면|주셔야|정해|결정)`,
    "(?:받아|확인해|봐|실측해|방문해)\\s*(?:봐)?야",
    `(?:请|麻烦|需要|等您?|告知|告诉我|发我|发给我|提供|确认)[^，。；]{0,10}${SPEC_ZH}`,
    `${SPEC_ZH}[^，。；]{0,10}(?:告知|告诉我|发我|发给我|提供一下|确认一下|定了|确定后|确认后)`,
  ].join("|"),
  "i",
);
const ASKS_ABOUT_SPEC = new RegExp(`${SPEC_EN}\\b|${SPEC_KO}|${SPEC_ZH}`, "i");
/** A question that needs an answer before a price can stand: which, what, how many, when. */
const OPEN_QUESTION =
  /\b(?:which|what|how\s+(?:many|much|big|large|long|soon)|when|where|who)\b[^.!?]*[?？]\s*$|(?:어떤|어느|몇|무엇|무슨|뭐|언제|어디|얼마)[^.!?]*(?:[?？]|까요|나요|가요|습니까)[.?]?\s*$|(?:哪|什么|多少|几[个件张份本套条种]|何时|怎么)[^。！]*[?？吗呢]?\s*$/i;
/** "Let me know if you want a different quantity" asks for nothing. */
const ONLY_IF_WANTED =
  /\bif\s+you(?:'d|\s+would)?\s+(?:like|want|prefer|need|wish)\b|\bshould\s+you\b|\bwhen\s+you(?:'re|\s+are)\s+ready\b|\bto\s+(?:go\s+ahead|proceed)\b|진행\s*(?:시|하시면|하실)|\bany\s+(?:changes?|questions?)\b|\bdifferent\b|원하시면|필요하시면|변경|수정|다른|如需|如果需要|如有|调整|修改|变更/i;

const QUESTION =
  /[?？]\s*$|(?:까요|나요|ㄴ가요|신가요|인가요|습니까|는지요|을지요)[.?]?\s*$|[吗呢][。?？]?\s*$/;
const AGAIN =
  /\bagain\b|\bre-?(?:send|sent|sending|attach\w*)\b|다시|재송부|재발송|재첨부|再次|重新/i;
const HISTORY =
  /\b(?:previous(?:ly)?|last\s+(?:week|month|year|time)|earlier|ago|yesterday|expired|no\s+longer\s+valid|gave\s+you|quoted\s+you|in\s+(?:january|february|march|april|may|june|july|august|september|october|november|december))\b|만료|过期|失效|지난|저번|작년|어제|예전|이전\s*(?:견적|금액|가격|주문)|上次|去年|昨天|之前(?:的|给|发|报)|以前的/i;

// Money that is not the price being quoted.
const OTHER_MONEY =
  /\b(?:deposits?|invoices?|invoiced|receipts?|payments?|paid|refunds?|refunded|balance|outstanding|overdue|owed?|credit\s+note|(?:previous|last|earlier)\s+order|minimum\s+order)\b|입금|계약금|선금|결제|청구|영수|환불|미수|잔금|세금계산서|지난\s*주문|定金|押金|订金|发票|付款|已付|退款|尾款|上一?笔订单/i;
/** "$50 off": the size of a discount, not a price. */
const DISCOUNT = new RegExp(
  `(?:${AMOUNT_SOURCE})\\s*(?:off\\b|discount|할인|优惠|折扣)|\\b(?:save|discount\\s+of)\\s+(?:${AMOUNT_SOURCE})`,
  "i",
);
const STARTS_WITH_AMOUNT = new RegExp(`^(?:${AMOUNT_SOURCE})(?![A-Za-z\\d])`, "i");
const BUDGET = /\bbudgets?\b|예산|금액대|预算|价位/i;
/** A price someone else named: the customer's own figure, or another shop's. */
const SOMEONE_ELSES =
  /\byou\s+(?:said|mentioned|wrote|were\s+quoted|paid|got|have|had)\b|\byou(?:'re|\s+are)\s+(?:working\s+with|at|on|thinking)\b|\byour\s+(?:budget|limit|cap|ceiling|figure|number|range|max(?:imum)?|target)\b|\b(?:they|them|their|theirs|his|her)\b|\b(?:suppliers?|vendors?|manufacturers?|subcontractors?)(?:'s)?\b|\b(?:another|similar|other)\s+(?:shop|company|vendor|supplier|client|customer|job|project|quote|place|guy|firm|printer)s?\b|\bsomeone\s+else\b|\bcompetitors?\b|\belsewhere\b|\bthey\s+(?:quoted|offered|charge)|\byou(?:'re|\s+are)?\s+(?:looking|hoping|wanting|expecting|planning)\s+to\b|\byou\s+(?:want|need|expect|can\s+spend|would\s+like)\b|\b(?:we|i)\s+(?:paid|were\s+quoted|was\s+quoted|got\s+a\s+quote)\b|타사|경쟁\s*(?:업체|사)|그쪽|거기서|고객님\s*(?:예산|말씀)|거래처|협력\s*업체|공급\s*업체|다른\s*(?:업체|곳|고객|건|분|손님)|타\s*고객|타\s*업체|비슷한\s*(?:건|작업|사례)|(?:말씀하신|원하시는|생각하시는|희망하시는)\s*(?:금액|가격|예산|\d[\d,]*\s?[만천]?\s?원)|供应商|供货商|厂商|厂家|别家|其他(?:公司|厂家|家|客户)|别的客户|另一位客户|别人|对方|他们|她们|人家|其他家|给的(?:价格|报价|价)|类似(?:的)?(?:项目|案例|客户)|您说的|您提到的/i;
/** "(was $2,700)" next to the new price is an aside, not the price stated. */
const FORMER_PRICE_ASIDE =
  /[(（]\s*(?:was|were|previously|originally|formerly|before|old\s+price|down\s+from|up\s+from|기존|이전|종전|原价|原来|之前)[^()（）]{0,30}[)）]/gi;
/** "PrintCo's quote is $380": a named third party's price. Case matters, so no `i` flag. */
const NAMED_THIRD_PARTY =
  /\b(?!(?:Here|That|It|What|There|Let|Today|Who|This)'s\b)[A-Z][A-Za-z0-9&.-]*'s\s+(?:\w+\s+)?(?:quote|quotation|estimate|price|offer|bid|rate)\b|\b(?:quote|quotation|estimate|price|offer|bid)\s+from\s+(?!us\b|our\b|me\b)[A-Za-z]/;
/** "The price is not $480": a figure the reply denies. */
const DENIED_PRICE = new RegExp(
  `(?:\\bnot|n't|\\bno\\s+longer)\\s+(?:${AMOUNT_SOURCE})|(?:${AMOUNT_SOURCE})\\s*(?:이|가|은|는)?\\s*(?:아닙니다|아니에요|아니예요|아니고|아니라|아닌|아니며)|(?:不是|并非|不再是)\\s*(?:${AMOUNT_SOURCE})|(?:${AMOUNT_SOURCE})[^，。,.]{0,6}(?:不对|有误|is\\s+wrong|was\\s+wrong|틀렸|잘못)`,
  "i",
);
/** Any word for the customer. A price sentence that holds one may be about the customer's figure. */
const SECOND_PERSON =
  /\b(?:you|your|yours|you're|you've|you'd|you'll)\b|고객님|귀하|귀사|님\s*쪽|손님|您|你|贵方|贵司|贵公司/i;
/**
 * "Your quote for 60 T-shirts is $690." "Here is your quote: $690 total.": the
 * whole sentence hands the customer their own quote. "Your" then says whose
 * quote it is, not whose figure. Nothing else may stand in the sentence: no
 * condition, no source ("from PrintCo"), no "should be", no second clause.
 */
const YOUR_QUOTE_IS = new RegExp(
  [
    `^(?:(?:hi|hello|dear|hey)\\s+[^,.!?]{1,30},\\s*)?(?:(?:here(?:'s|\\s+is)|this\\s+is|below\\s+is)\\s+)?your\\s+(?:final\\s+|full\\s+|updated\\s+|revised\\s+)?(?:quote|quotation|estimate|total|price)(?:\\s+for\\s+(?:(?!\\b(?:if|when|once|unless|until|without|before|after|from|by|and|or|but|not|with|is|was)\\b)[^.,;:?!$€£¥₩]){1,60})?\\s*(?:\\s(?:is|comes\\s+to|comes\\s+out\\s+(?:to|at))|[:–—-])\\s*(?:a\\s+total\\s+of\\s+)?(?:${AMOUNT_SOURCE})(?:\\s*,?\\s*(?:in\\s+)?(?:total|all\\s+in|altogether|(?:plus|including|incl\\.?|excluding|excl\\.?|before|\\+)\\s+(?:sales\\s+)?(?:tax|vat|gst)))?\\s*[.!]?\\s*$`,
    `^(?:고객님|귀하|귀사)(?:의|께서\\s*요청하신)?\\s*(?:[^.,?!]{1,30}\\s)?견적(?:서|가|\\s*금액)?(?:은|는)?\\s*(?:총\\s*)?(?:${AMOUNT_SOURCE})\\s*(?:입니다|이에요|예요)\\s*[.!]?\\s*$`,
    `^(?:您|贵司|贵公司)的\\s*(?:[^，。,.？?！!]{1,20})?(?:报价|总价)(?:是|为|[:：])\\s*(?:${AMOUNT_SOURCE})\\s*[。.!！]?\\s*$`,
  ].join("|"),
  "i",
);
/** A line that only closes the mail. */
const CLOSING_SENTENCE =
  /^(?:(?:many\s+)?thanks?(?:\s+you)?(?:\s+(?:again|so\s+much|very\s+much|a\s+lot))?|(?:best|kind|warm)\s+regards|regards|cheers|best|sincerely|have\s+a\s+(?:good|great|nice)\s+\w+|감사합니다|고맙습니다|수고하세요|좋은\s*하루\s*(?:되세요|보내세요)|谢谢|祝好|此致|敬礼)[\s,.!~。！]*$/i;
/** How many more sentences a reply may hold after the one that states the price. */
const MAX_SENTENCES_AFTER_PRICE = 1;
/** The shop states its own offer, even next to someone else's price: "we can do it at their price". */
const OWN_OFFER =
  /\b(?:we|i)\s+(?:can|could|will|are\s+able\s+to)\s+(?:also\s+)?(?:do|match|offer|make|meet|go)\b|\b(?:we|i)'ll\s+(?:do|match|offer)\b|저희(?:도|가|는)?[^.!?\n]{0,20}(?:해\s*드|가능|맞춰)|我们(?:也)?(?:可以|能|能够)(?:做|按|给|接)/i;
/** A price that was, not the price that is. */
const PAST_PRICE = /\b(?:was|were|charged|used\s+to|back\s+in)\b|이?었습니다|였습니다|였어요|했었/i;
const GUESS =
  /\b(?:ballpark|rough(?:ly)?|approx(?:imately)?|about|around|probably|maybe|guess|not\s+sure|something\s+like|in\s+the\s+region\s+of|give\s+or\s+take)\b|대략|대충|아마|것\s*같|정도\s*(?:나올|될|예상)|예상|大概|大约|左右|估计|差不多|不确定/i;
const CANNOT =
  /\b(?:can(?:'t|not)|unable|won't|isn't\s+possible|not\s+possible)\b|어렵|불가|힘들|无法|不能|做不了/i;
const RANGE = new RegExp(
  [
    `\\b(?:between|(?<!\\bdown\\s)(?<!\\bup\\s)from|starting\\s+(?:at|from)|starts?\\s+(?:at|from)|as\\s+low\\s+as|up\\s+to|under|over|less\\s+than|more\\s+than|at\\s+least|or)\\s+(?:just\\s+|only\\s+|about\\s+|around\\s+)?(?:${AMOUNT_SOURCE})`,
    `\\d\\s*(?:[-–~∼〜]|\\bto\\b)\\s*(?:${AMOUNT_SOURCE})`,
    `(?:${AMOUNT_SOURCE})\\s*(?:부터|이상|이하|이내|미만|대(?![가-힣])|선|起|以内|以上|以下|左右)`,
  ].join("|"),
  "i",
);
const PRICE_WORD =
  /\b(?:quotes?|quotation|estimate|price[ds]?|pricing|costs?|total|subtotal|comes?\s+(?:out\s+)?to|came\s+(?:out\s+)?to|works?\s+out|each|apiece|per\s+\w+|we\s+can\s+do|can\s+offer|charge|rate|fee)\b|[:：=]\s?(?:US|HK|CA|AU)?[$€£¥₩￥]\s?\d|\b(?:is|are|be|it's|that's|for|at|of|to)\s+(?:only\s+|just\s+|about\s+|around\s+|approximately\s+)?(?:US|HK|CA|AU)?[$€£¥₩]|견적|단가|금액|가격|비용|합계|총|기준|[개매부장권]당|부가세|VAT|입니다|이며|이고|이에요|예요|됩니다|나옵니다|나와요|듭니다|들어갑니다|에\s*(?:해\s*드|가능|맞춰)|报价|估价|价格|价钱|费用|收费|做下来|算下来|包(?:安装|邮|运|送)|单价|总价|合计|总计|共计|一共|总共|含税|优惠价|每[个件张份本套米]|元\s?[/每]|[是为]\s?(?:人民币|[¥￥])?\d|[条个件张份本套米]\s?\d/i;
/** A rate or a unit price: the job's price only once a total stands next to it. */
const RATE =
  /\/\s?(?:hr|hour|h|㎡|m2|m²|sq\.?\s?(?:ft|m)|시간|小时)|\bper\s+\S+|\b(?:an|a)\s+(?:hour|hr|day|sq(?:uare)?\.?\s*(?:ft|foot|feet|m|meters?|metres?)|word|page|minute|sheet|box|piece)\b|\bbase\s+(?:rate|price)\b|\bhourly\b|\beach\b|\bapiece\b|시간당|㎡당|m2당|평당|[개매부장권건]당|단가|每小时|每平(?:方|米)?|每[个件张份本套米条]|单价/i;
/** A side fee named right before its amount: setup, design, sample, shipping. */
const FEE = new RegExp(
  `(?:\\b(?:set-?up|design|artwork|sample|proof(?:ing)?|rush|shipping|delivery|postage|call-?out|consult(?:ation)?|site\\s+visit|minimum)\\b(?:(?!\\bincl)[^.,;$€£¥₩]){0,25}|(?:打样费|设计费|样品费|开版费|运费|快递费|安装费|시안비|디자인비|샘플비?|출장비|배송비|택배비|퀵비|설치비)(?:(?![포含])[^,.，。]){0,8})(?:${AMOUNT_SOURCE})`,
  "i",
);
const TOTAL =
  /\b(?:total|in\s+all|altogether|all\s+in|all-in|comes?\s+(?:out\s+)?to|came\s+(?:out\s+)?to)\b|합계|총|모두|合计|总计|共计|总共|一共|总价|共\s?\d/i;
const QUANTITY =
  /\b\d[\d,]*\s?(?:pcs|pieces|units|copies|sheets|sets|pairs|shirts|mugs|flyers|cards|banners|signs|stickers|posters|people|guests|pages|words)\b|\d[\d,]*\s?(?:개|부|매|장|권|건|명|인분|세트|个|件|张|份|本|套|条|人)(?![가-힣]*당)|\bmin(?:imum)?\.?\s+(?:of\s+)?\d|\bMOQ\b|起订|최소\s*\d/i;
const PRICE_NOUN =
  /\b(?:prices?|pricing|costs?|amount|figures?|numbers)\b|금액|가격|단가|价格|金额/gi;

const LINK_POINTER =
  /\b(?:here|below|link|url|following|view|download|open|access|click|online|folder|portal|drive|uploaded|shared)\b|아래|링크|주소|다음|여기|온라인|드라이브|클라우드|以下|链接|网址|地址|点击|下方|这里|此处|在线|网盘|云盘/i;
const QUOTE_FORM =
  /\b(?:forms?|templates?|fill|submit|requests?|custom|contact|get\s+(?:an?|your)|instant|calculator|sign\s+up|register)\b|신청|양식|서식|작성해|계산기|바로가기|申请|填写|表格|模板|获取|在线报价|点这里|点击这里/i;

const AUTO_REPLY =
  /\b(?:do\s+not\s+reply|ticket\s*(?:#|no\.?|number)\s*\d+|automatic\s+reply|auto(?:matic|mated)?[\s-]*(?:reply|response|responder)|out\s+of\s+(?:the\s+)?office|(?:am|i'm|currently|will\s+be|be)\s+on\s+(?:annual\s+|parental\s+)?leave|away\s+from\s+(?:my|the)\s+(?:desk|office))\b|자동\s*(?:응답|회신|답장)|부재\s*중|휴가\s*중|自动回复|自動回覆|休假|外出中|不在办公室/i;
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
  /**
   * An open condition: a promise or delay about the quote, a figure that is
   * not final, or something the customer still has to send or decide.
   */
  waits: boolean;
  /** Takes something back: "ignore the earlier one", "sent by mistake". */
  retracts: boolean;
  /** Promises to send, quote, answer, check or confirm something later, whatever it is. */
  promises: boolean;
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
  const text = raw.replace(REQUEST_PHRASE, " ").replace(FORMER_PRICE_ASIDE, " ");
  const validity = VALIDITY.test(text);
  const found = [
    ...CUES.flatMap(([cue, pattern]) => spans(text, pattern).map((span) => ({ ...span, cue }))),
    ...spans(text, AMOUNT).map((span) => ({ ...span, cue: "amount" as const })),
    ...spans(text, new RegExp(LINK, "g")).map((span) => ({ ...span, cue: "link" as const })),
    // A time word next to "valid" dates the validity, not the delivery.
  ].filter(({ cue }) => !(validity && cue === "soon"));
  const quote = nearest(text, QUOTE_WORD, found);
  const named = nearest(text, QUOTE_WORD, found);
  const cues = new Set(found.map(({ cue }) => cue));
  const promised =
    named.includes("later") ||
    named.includes("soon") ||
    // "I will confirm the price": a price that is still to come.
    nearest(text, PRICE_NOUN, found).includes("later") ||
    PROMISE_WITHOUT_NOUN.test(text);
  const courtesy = DEPENDS_ON_CUSTOMER.test(text) && CHANGE_OR_GO_AHEAD.test(text);
  const unsettled =
    (spans(text, QUOTE_WORD).length > 0 || cues.has("amount")) &&
    NOT_FINAL.test(text) &&
    !IS_FINAL.test(text);
  const asks =
    !ONLY_IF_WANTED.test(text) &&
    (NEEDS_FROM_CUSTOMER.test(text) ||
      (QUESTION.test(text) && (ASKS_ABOUT_SPEC.test(text) || OPEN_QUESTION.test(text))));
  return {
    text,
    line,
    quote,
    named,
    cues,
    mentions: spans(text, QUOTE_WORD).length > 0,
    question: QUESTION.test(text),
    waits:
      (promised && !courtesy) ||
      unsettled ||
      asks ||
      NOT_READY.test(text) ||
      ANSWERS_INLINE.test(text),
    retracts: RETRACTS.test(text),
    promises:
      !courtesy &&
      (cues.has("later") ||
        PROMISE_WITHOUT_NOUN.test(text) ||
        (cues.has("soon") && ANSWER_VERB.test(text))),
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
      !SOMEONE_ELSES.test(text) &&
      !NAMED_THIRD_PARTY.test(text) &&
      !QUOTE_FORM.test(text) &&
      (!HISTORY.test(text) || AGAIN.test(text)),
  );
  // The file says it is a quote: any sentence that hands something over will do.
  if (
    names.some(
      (name) =>
        QUOTE_FILENAME.test(name) && !REQUEST_FILENAME.test(name) && !FORM_FILENAME.test(name),
    ) &&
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
        !FORM_FILENAME.test(name) &&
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
  // Ownership: the price must be the shop's own offer, not one another party gave or holds.
  if ((SOMEONE_ELSES.test(text) || NAMED_THIRD_PARTY.test(text)) && !OWN_OFFER.test(text)) {
    return false;
  }
  if (PAST_PRICE.test(text) || DISCOUNT.test(text)) return false;
  // "It isn't $720" denies a price; "it isn't $720, it's $790" corrects one.
  if (DENIED_PRICE.test(text) && spans(text, AMOUNT).length < 2) return false;
  if (RANGE.test(text) || GUESS.test(text) || CANNOT.test(text)) return false;
  if (quote.includes("later") || quote.includes("soon")) return false;
  // A rate is not the job's price unless a total or the customer's quantity
  // stands with it; a side fee only counts as a row of a table.
  if (RATE.test(text) && !TOTAL.test(text) && !QUANTITY.test(text)) return false;
  if (table) return true;
  if (FEE.test(text) && !TOTAL.test(text)) return false;
  if (cues.has("later")) return false;
  return PRICE_WORD.test(text) || TOTAL.test(text) || STARTS_WITH_AMOUNT.test(text.trim());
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
  if (readings.some(({ promises }) => promises)) return false;
  // Nor in a sentence that speaks of the customer ("the ceiling on your side is
  // $2,000"): whose figure it is cannot be told.
  // The one exception names the quote as theirs and says nothing more.
  const own = ({ text: said }: Reading) =>
    !SECOND_PERSON.test(said) || YOUR_QUOTE_IS.test(said.trim());
  const stated = readings.findIndex((reading) => own(reading) && statesPrice(reading, false));
  if (stated >= 0) {
    // A price that is followed by more than a closing line is the start of a
    // conversation, not its answer.
    const after = readings
      .slice(stated + 1)
      .filter((reading) => !CLOSING_SENTENCE.test(reading.text) && !statesPrice(reading, true));
    return after.length <= MAX_SENTENCES_AFTER_PRICE;
  }
  return (
    text.split(/\r?\n/).filter((line) => !SECOND_PERSON.test(line) && isPriceRow(line)).length >= 2
  );
}

function linkEvidence(readings: readonly Reading[]): boolean {
  const ready = ({ text, quote, named, question, mentions }: Reading) =>
    mentions &&
    !question &&
    ![...quote, ...named].some((cue) => cue === "later" || cue === "soon") &&
    !QUOTE_FORM.test(text) &&
    !SOMEONE_ELSES.test(text) &&
    !HISTORY.test(text) &&
    !CANNOT.test(text);
  const strict = (reading: Reading) => spans(reading.text, QUOTE_WORD).length > 0 && ready(reading);
  return readings.some((reading, index) => {
    const previous = readings[index - 1];
    const next = readings[index + 1];
    const points = (pointer: Reading) =>
      !pointer.question &&
      !pointer.waits &&
      !QUOTE_FORM.test(pointer.text) &&
      LINK_POINTER.test(pointer.text);
    if (reading.cues.has("link")) {
      // The sentence names the quote and carries the link...
      if (strict(reading)) return reading.quote.includes("link") || LINK_POINTER.test(reading.text);
      // ...or points at the link ("view it here: ...") right after one that does...
      if (previous !== undefined && strict(previous) && points(reading)) return true;
      // ...or is the link alone, under "Your quote is online." "You can view it here:".
      const before = readings[index - 2];
      return (
        reading.text.replace(/[\s<>()[\]]/g, "") === LINK &&
        previous !== undefined &&
        before !== undefined &&
        previous.line < reading.line &&
        points(previous) &&
        strict(before)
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

/** A short line with no sentence in it: a name, a company, a phone number. */
function isNameLine(line: string): boolean {
  if (line.length > 40 || /[.!?。！？:：]$/.test(line) || line.split(/\s+/).length > 5)
    return false;
  const { cues, mentions } = read({ text: line, line: 0 });
  return !mentions && cues.size === 0;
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
  // An HTML body the bounded extraction may have misread (quoted history not
  // cut, or the end not seen) is never evidence.
  if (!readBody(message).exact) return null;
  const text = withoutSignature(
    simplified(composedText(message)).replace(URL, ` ${LINK} `),
    isNameLine,
  );
  if (!text.trim() || AUTO_REPLY.test(text)) return null;
  const readings = sentencesOf(text).map(read);
  // A promise about the quote keeps the customer waiting, whatever else is here.
  if (readings.some(({ waits }) => waits)) return null;
  // A retraction delivers only when the same reply then states the correct
  // price in a sentence of its own; a file or a link is not enough to tell
  // which of the two the customer should use.
  if (readings.some(({ retracts }) => retracts)) {
    return !readings.some(({ promises }) => promises) &&
      readings.some(
        (reading) =>
          !reading.retracts && !SECOND_PERSON.test(reading.text) && statesPrice(reading, false),
      )
      ? "price"
      : null;
  }
  if (attachmentEvidence(readings, attachmentNames(message))) return "attachment";
  if (priceEvidence(text, readings)) return "price";
  return linkEvidence(readings) ? "link" : null;
}

const MAX_SHADOW_IDS = 5_000;
const shadowed = new Set<string>();

/** One log line per sent message a closed flag held back. A count: no user, no mail data. */
function shadow(flag: string, message: gmail_v1.Schema$Message): void {
  const key = `${flag}:${message.id ?? ""}`;
  if (shadowed.has(key)) return;
  if (shadowed.size >= MAX_SHADOW_IDS) shadowed.clear();
  shadowed.add(key);
  console.log(`[customer-replies] quote evidence shadow=1 flag=${flag} (closed, request kept)`);
}

/** Main's rule on this message; a body the bounded extraction may have read differently keeps the customer. */
function mainDelivers(message: gmail_v1.Schema$Message): boolean {
  const { text, exact } = readBody(message);
  if (!exact) return false;
  const subject =
    message.payload?.headers?.find((entry) => entry.name?.toLowerCase() === "subject")?.value ?? "";
  const names = walk(message.payload, 0, [])
    .map((part) => part.filename?.trim() ?? "")
    .filter(Boolean);
  return mainRuleDelivers(subject, text, names);
}

/**
 * True only when the newly written text of this reply hands over a quote.
 *
 * With both flags closed to the user the answer is main's, unchanged (see
 * gmail-quote-delivery-main-rule.ts), and what the reworked rules would have
 * added is only counted. QUOTE_EVIDENCE_V2_ENABLED switches attachment and
 * link evidence to the reworked rules; QUOTE_PRICE_EVIDENCE_ENABLED does the
 * same for a price stated in the body.
 */
export function deliversQuote(message: gmail_v1.Schema$Message, userId?: string): boolean {
  return quoteDeliveredBy(message, userId) !== null;
}

/** deliversQuote, with what proved it: a reworked rule's evidence, or main's rule. */
export function quoteDeliveredBy(
  message: gmail_v1.Schema$Message,
  userId?: string,
): QuoteDeliveryEvidence | "main-rule" | null {
  const v2 = openTo(QUOTE_EVIDENCE_V2_FLAG, userId);
  const price = openTo(QUOTE_PRICE_EVIDENCE_FLAG, userId);
  const evidence = quoteDeliveryEvidence(message);
  if (!v2 && !price) {
    const delivered = mainDelivers(message);
    if (!delivered && evidence !== null) {
      shadow(evidence === "price" ? QUOTE_PRICE_EVIDENCE_FLAG : QUOTE_EVIDENCE_V2_FLAG, message);
    }
    return delivered ? "main-rule" : null;
  }
  if (evidence === null) return null;
  if (evidence === "price" ? price : v2) return evidence;
  // One flag is open and this kind of evidence belongs to the other: deliver
  // only where main's rule agrees, and count the rest.
  if (mainDelivers(message)) return "main-rule";
  shadow(evidence === "price" ? QUOTE_PRICE_EVIDENCE_FLAG : QUOTE_EVIDENCE_V2_FLAG, message);
  return null;
}
