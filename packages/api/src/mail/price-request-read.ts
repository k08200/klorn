/**
 * What price-request-words.ts finds, as a CustomerRequest with the deadline the
 * mail states for the answer. Behind PRICE_REQUEST_WORDS_ENABLED (OFF by
 * default), read per call.
 */

import { flagMode } from "../config.js";
import {
  type CustomerRequest,
  classifyCustomerRequest,
  requestSentences,
} from "./customer-reply-deadline.js";
import { chineseQuoteDeadline } from "./customer-request-zh.js";
import { ownSentences, type PriceRequest, readPriceRequest } from "./price-request-words.js";

export const PRICE_REQUEST_WORDS_FLAG = "PRICE_REQUEST_WORDS_ENABLED";
export const priceRequestWordsOpen = () => flagMode(PRICE_REQUEST_WORDS_FLAG) === "on";

/** A sentence that says when the answer is wanted: "I need to know by 5 PM today". */
const ANSWER_BY =
  /\b(?:(?:need|have|like|want|hoping)\s+to\s+(?:know|hear|decide)|let\s+(?:me|us)\s+know|get\s+back\s+to\s+(?:me|us)|(?:reply|respond|answer|quote|price|estimate|numbers?|figures?))\b[^.?!]*?(?=\b(?:by|before|no\s+later\s+than)\b)/i;
/** The work is what is due by then, not the answer. */
const JOB_BY =
  /\b(?:deliver(?:ed|y)?|done|ready|finished|completed?|printed|installed|made|fixed|repaired|shipped|picked\s+up|in\s+hand|event|wedding|party)\s+(?:by|before)\b/i;
const BY = /\b(?:by|before|no\s+later\s+than)\b/i;
const ANSWER_BY_KO =
  /까지[^.?!]{0,30}(?:견적|금액|가격|단가|비용|답|회신|알려|말씀|연락)|(?:견적|금액|가격|단가|비용|답변?|회신)[^.?!]{0,16}까지/;

/**
 * The deadline in `sentence`, read by classifyCustomerRequest in a request it
 * knows, so time zones and doubtful dates are treated as they are everywhere.
 */
function deadlineIn(sentence: string, receivedAt: Date, timeZone: string) {
  const until = sentence.indexOf("까지");
  const by = until < 0 ? sentence.search(BY) : -1;
  if (until < 0 && by < 0) return null;
  const known =
    until < 0
      ? `Please send me a quote ${sentence.slice(by)}`
      : `${sentence.slice(0, until)}까지 견적 보내주세요`;
  const read = classifyCustomerRequest(known, receivedAt, timeZone, true);
  return read?.kind === "dated" ? read.due : null;
}

function answerDue(
  found: PriceRequest,
  sentences: readonly string[],
  receivedAt: Date,
  timeZone: string,
) {
  const stated = sentences.filter(
    (sentence) =>
      !JOB_BY.test(sentence) &&
      ((sentence === found.sentence && found.ownDeadline) ||
        ANSWER_BY.test(sentence) ||
        ANSWER_BY_KO.test(sentence)),
  );
  const dues = stated.flatMap((sentence) => deadlineIn(sentence, receivedAt, timeZone) ?? []);
  // Two different times for the answer: neither is believed.
  return dues.every(({ dueAt }) => +dueAt === +dues[0].dueAt) ? dues[0] : undefined;
}

/** What a mail classifyCustomerRequest does not read asks for, or null. */
export function readPriceRequestMail(
  mail: { subject: string; text: string },
  receivedAt: Date,
  timeZone: string,
  chinese: boolean,
): CustomerRequest | null {
  const all = requestSentences(mail.text);
  const found = readPriceRequest(all, mail.subject);
  if (!found) return null;
  const reason = found.sentence.slice(0, 240);
  const due =
    answerDue(found, ownSentences(all), receivedAt, timeZone) ??
    (chinese ? chineseQuoteDeadline(mail.text, reason, receivedAt, timeZone) : null);
  return due
    ? { kind: "dated", due: { reason, deadline: due.deadline, dueAt: due.dueAt, quote: true } }
    : { kind: "undated", reason };
}
