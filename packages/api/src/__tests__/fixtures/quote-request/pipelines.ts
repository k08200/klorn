/**
 * The two stages a mail passes before Today lists it, as main ran them at
 * 567a464 (the frozen copy) and as this tree runs them for one user (whose
 * flag is read per call). Senders are unlabelled, as a new customer is: the
 * reader runs in quote-only mode. The model's answers, where a caller has
 * them, are passed in: nothing here calls a model.
 */

import { escapeLikePattern } from "../../../db-like.js";
import { isAutomatedSender } from "../../../judge/keyword-policy.js";
import {
  QUOTE_BODY_SEARCH_TERMS,
  QUOTE_SHORT_SEARCH_TERMS,
} from "../../../mail/customer-reply-deadline.js";
import { quoteRequestModelReadOpenTo } from "../../../mail/quote-request-model-read.js";
import { wideQuoteBodyMatch, wideQuoteMatches } from "../../../mail/quote-request-shortlist.js";
import { mailText, type RequestCase, type RequestPipeline, whereMatches } from "./harness.js";
import * as main from "./main-567a464.js";

export const BENCH_RECEIVED_AT = new Date("2026-12-14T15:00:00.000Z");
export const BENCH_TIME_ZONE = "America/New_York";

/** The shortlist filter the page query sends, built as the queries build it. */
export function termFilters(bodyTerms: readonly string[], shortTerms: readonly string[]) {
  const any = (field: string, terms: readonly string[]) => ({
    OR: terms.map((term) => ({
      [field]: { contains: escapeLikePattern(term), mode: "insensitive" as const },
    })),
  });
  return { OR: [any("body", bodyTerms), any("snippet", shortTerms), any("subject", shortTerms)] };
}

const MAIN_FILTER = termFilters(main.QUOTE_BODY_SEARCH_TERMS, main.QUOTE_SHORT_SEARCH_TERMS);

export const mainPipeline: RequestPipeline = {
  shortlisted: (item) => whereMatches(MAIN_FILTER, mailText(item)),
  read: (item) => {
    if (isAutomatedSender(item.from)) return false;
    const { body, snippet, subject } = mailText(item);
    return (
      main.classifyCustomerRequest(
        body || snippet || subject,
        BENCH_RECEIVED_AT,
        BENCH_TIME_ZONE,
        true,
      ) !== null
    );
  },
};

export function currentFilter(userId: string) {
  return quoteRequestModelReadOpenTo(userId)
    ? { OR: [wideQuoteBodyMatch, ...wideQuoteMatches] }
    : termFilters(QUOTE_BODY_SEARCH_TERMS, QUOTE_SHORT_SEARCH_TERMS);
}

/**
 * This tree for one user. `modelSaysRequest` stands for the model's answers
 * (by mail id); without it the reader is main's alone, which is what Today
 * shows until an answer is in.
 */
export function currentPipeline(
  userId: string,
  modelSaysRequest?: (item: RequestCase) => boolean,
): RequestPipeline {
  const filter = () => currentFilter(userId);
  return {
    shortlisted: (item) => whereMatches(filter(), mailText(item)),
    read: (item) =>
      mainPipeline.read(item) ||
      (quoteRequestModelReadOpenTo(userId) &&
        !isAutomatedSender(item.from) &&
        modelSaysRequest?.(item) === true),
  };
}
