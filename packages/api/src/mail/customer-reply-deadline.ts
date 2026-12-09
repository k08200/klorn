import { findDueSpans, resolveDueText } from "../pim/commitment-due.js";

const REPLY_REQUEST =
  /\b(?:please\s+(?:reply|respond|confirm|let (?:me|us) know|get back|send (?:me|us|(?:a|the|your) (?:quote|estimate|proposal)))|(?:can|could|would|will) you\s+(?:please\s+)?(?:reply|respond|confirm|let (?:me|us) know|get back|send (?:me|us|(?:a|the|your) (?:quote|estimate|proposal))))\b|(?:회신|답장|답변|확인|견적)[^.!?\n]{0,24}(?:부탁|주세요|주실|주시면)|알려\s*주세요/i;
const QUOTE_BOUNDARY =
  /^(?:\s*>|\s*On .+ wrote:\s*$|\s*-{2,}\s*(?:Original Message|Forwarded message|전달된 메시지)|\s*(?:From|보낸 사람)\s*:)/im;
const EN_DEADLINE = /\b(?:by|before|no later than)\s*$/i;
const NEGATED_REQUEST =
  /\b(?:no (?:need|reply)|(?:don't|do not|needn't|shouldn't) (?:need to )?(?:reply|respond))\b|(?:답변|답장|회신).{0,10}(?:불필요|필요 없)/i;
const UNPARSED_TIME = /^\s+(?:at\s+\d|\d{1,2}\s*시)/i;

// The database uses these terms to shortlist rows. The patterns below decide
// whether the recipient is being asked for a quote by the extracted deadline.
export const QUOTE_SEARCH_TERMS = ["quote", "quotation", "estimate", "견적"] as const;

const QUOTE_BEFORE_DEADLINE =
  /^(?:please\s+|(?:can|could|would|will) you\s+(?:please\s+)?)(?:(?:send|provide|share|give|submit)\s+(?:(?:me|us)\s+)?(?:a|an|the|your)\s+(?:quote|quotation|estimate)|quote\s+(?:me|us))\s+(?:by|before|no later than)\s*$/i;
const REPLY_BEFORE_DEADLINE =
  /^(?:please\s+|(?:can|could|would|will) you\s+(?:please\s+)?)(?:reply|respond|get back to (?:me|us))\s+(?:by|before|no later than)\s*$/i;
const QUOTE_AFTER_DEADLINE = /^\s+with\s+(?:a|an|the|your)\s+(?:quote|quotation|estimate)\b/i;
const KOREAN_QUOTE_REQUEST =
  /^\s*견적(?:서)?(?:을|를)?\s*(?:(?:회신|답장|제출)\s*(?:부탁|해\s*주)|(?:보내|주|알려)\s*(?:주세|주실|주시면|실\s*수|세요)|부탁(?:드리|해))/;
const KOREAN_QUOTE_BEFORE_DEADLINE = /^견적(?:서)?(?:을|를|은|는)?\s*$/;
const EXPLICIT_ZONE =
  /\b(?:UTC|GMT|[ECMP][SD]?T|KST|JST|CET|CEST|BST|IST)\b|\b(?:Eastern|Central|Mountain|Pacific|Korea)\s+(?:standard\s+|daylight\s+)?time\b|[+-]\d{2}:?\d{2}\b|한국\s*(?:시간|표준시)|미국\s*(?:동부|서부)\s*시간/i;

function isQuoteDeadline(prefix: string, suffix: string) {
  if (/^\s*까지/.test(suffix)) {
    const request = suffix.replace(/^\s*까지\s*/, "");
    return (
      KOREAN_QUOTE_REQUEST.test(request) ||
      (KOREAN_QUOTE_BEFORE_DEADLINE.test(prefix) && KOREAN_QUOTE_REQUEST.test(`견적 ${request}`))
    );
  }
  return (
    QUOTE_BEFORE_DEADLINE.test(prefix) ||
    (REPLY_BEFORE_DEADLINE.test(prefix) && QUOTE_AFTER_DEADLINE.test(suffix))
  );
}

interface DeadlineSpan {
  reason: string;
  deadline: string;
  resolved: ReturnType<typeof resolveDueText>;
  explicitZone: boolean;
  quote: boolean;
}

export interface CustomerReplyDeadline {
  reason: string;
  deadline: string;
  dueAt: Date;
  /**
   * True when the tracked deadline is a request for a quote (the same detector
   * unlabeled quote-only mail has always used). Such a request is complete only
   * once a quote is delivered, not on the first reply.
   */
  quote: boolean;
}

// The first span decides; every other span must agree on the same instant.
function settle(spans: readonly DeadlineSpan[], rejectExplicitZone: boolean) {
  const first = spans[0];
  if (!first || first.resolved.status !== "resolved") return null;
  const dueAt = first.resolved.dueAt;
  if (
    spans.some(
      ({ resolved, explicitZone }) =>
        (rejectExplicitZone && explicitZone) ||
        resolved.status !== "resolved" ||
        +resolved.dueAt !== +dueAt,
    )
  ) {
    return null;
  }
  return { reason: first.reason, deadline: first.deadline, dueAt };
}

export function customerReplyDeadline(
  text: string,
  referenceDate: Date,
  timeZone: string,
  quoteOnly = false,
): CustomerReplyDeadline | null {
  const original = text.slice(0, 16_000).split(QUOTE_BOUNDARY, 1)[0] ?? "";
  const sentences = original.split(/\r?\n|[;!?。！？]+\s*|(?<!\b[ap]\.m)\.\s+(?=[A-Z가-힣])/i);
  const spans = sentences.flatMap((sentence): DeadlineSpan[] => {
    const reason = sentence.replace(/\s+/g, " ").trim();
    if (NEGATED_REQUEST.test(reason)) return [];
    return findDueSpans(reason).flatMap(({ phrase: deadline, start, end }) => {
      const prefix = reason.slice(0, start);
      const suffix = reason.slice(end);
      if (!EN_DEADLINE.test(prefix) && !/^\s*까지/.test(suffix)) return [];
      if (UNPARSED_TIME.test(suffix)) return [];
      const quote = isQuoteDeadline(prefix, suffix);
      if (quoteOnly ? !quote : !quote && !REPLY_REQUEST.test(reason)) return [];
      const resolved = resolveDueText(deadline, { referenceDate, timeZone });
      return [
        {
          reason: reason.slice(0, 240),
          deadline,
          resolved,
          explicitZone: EXPLICIT_ZONE.test(reason),
          quote,
        },
      ];
    });
  });
  const quoteSpans = spans.filter(({ quote }) => quote);
  if (quoteSpans.length) {
    // A quote request keeps the quote's own deadline even when a labelled
    // customer also asked for a generic reply earlier in the same mail.
    const due = settle(quoteSpans, quoteOnly);
    return due ? { ...due, quote: true } : null;
  }
  if (quoteOnly) return null;
  // Requests without a quote keep the original first-deadline priority.
  const due = settle(spans, false);
  return due ? { ...due, quote: false } : null;
}
