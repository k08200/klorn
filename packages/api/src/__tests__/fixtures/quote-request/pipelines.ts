/**
 * The two stages a mail passes before Today lists it, as main ran them at
 * 567a464 (the frozen copy). Senders are unlabelled, as a new customer is: the
 * reader runs in quote-only mode.
 */

import { escapeLikePattern } from "../../../db-like.js";
import { isAutomatedSender } from "../../../judge/keyword-policy.js";
import { mailText, type RequestPipeline, whereMatches } from "./harness.js";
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
