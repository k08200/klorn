/**
 * The attachment rule main had before the detector was reworked (513db23),
 * kept word for word: a present-tense "attached is our quote" statement with
 * no hedge on any quote mention, and an attachment whose file name names a
 * quote. It is the only evidence that delivers while QUOTE_EVIDENCE_V2_ENABLED
 * is closed, and then only where the reworked rules agree, so with every flag
 * unset this module never removes a customer that main kept.
 *
 * The text it reads is cut at main's own reply boundaries; the HTML boundary is
 * the bounded one from gmail-quote-delivery.ts (main's was quadratic).
 */

import type { gmail_v1 } from "googleapis";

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
const HEDGE = [
  /\b(?:will|shall|going\s+to|gonna|soon|shortly|later|tomorrow|next\s+(?:week|day|month)|once|after\s+(?:we|i)|when\s+(?:we|i)|on\s+(?:the|its)\s+way|to\s+follow|follow(?:ing)?\s+up|working\s+on|prepar(?:e|ing)|review(?:ing)?|drafts?|pending|not|no\s+longer|previous(?:ly)?|last\s+(?:week|month|year|time)|earlier|ago|before)\b|'ll\b|n't\b/i,
  /드리겠|드릴게|드릴\s*예정|예정|준비|검토|곧|나중|추후|내일|다음\s*주|이후|않|못|아직|지난|이전|전에/,
  /将|会|稍后|明天|准备|尚未|还没|之前|上次/,
];
const SENTENCES = /\r?\n|[!?。！？]+\s*|\.(?:\s+|$)/;
/** A blank form or template for the customer to fill in is not a quote. */
const FORM = /\bforms?\b|\btemplates?\b|양식|서식|템플릿|申请表|表格|模板/i;

/**
 * @param composed the newly written text, as composedText() returns it
 * @param names file names of the message's attachments
 */
export function mainAttachmentRuleDelivers(
  subject: string,
  composed: string,
  names: readonly string[],
): boolean {
  if (FORWARD_SUBJECT.test(subject)) return false;
  const text = (composed.split(MAIN_TEXT_QUOTE_BOUNDARY, 1)[0] ?? "").trim();
  if (!text || FORM.test(text)) return false;
  const sentences = text
    .split(SENTENCES)
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const mentions = sentences.filter((sentence) => QUOTE_NOUN.test(sentence));
  if (!mentions.length || mentions.some((sentence) => HEDGE.some((re) => re.test(sentence)))) {
    return false;
  }
  return (
    mentions.some((sentence) => ATTACHED_STATEMENT.some((re) => re.test(sentence))) &&
    names.some((name) => QUOTE_FILENAME.test(name) && !FORM.test(name))
  );
}
