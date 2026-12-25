/**
 * Prints the quote REQUEST detection benchmark: main's pipeline (the shortlist
 * terms and classifyCustomerRequest as they are with every flag unset), then
 * the pipeline with QUOTE_REQUEST_V2_ENABLED.
 *
 *   pnpm --filter @klorn/api bench:quote-request          # the tables
 *   pnpm --filter @klorn/api bench:quote-request --ids    # plus failing ids, held-out aside
 *
 * No database, network or model is used.
 */

import {
  type RequestCase,
  type RequestCaseSet,
  type RequestPipeline,
  requestScoreTable,
  scoreRequestCases,
  shortlisted,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import {
  classifyCustomerRequest,
  QUOTE_BODY_SEARCH_TERMS,
  QUOTE_SHORT_SEARCH_TERMS,
} from "../src/mail/customer-reply-deadline.js";
import {
  QUOTE_BODY_SEARCH_TERMS_V2,
  QUOTE_SHORT_SEARCH_TERMS_V2,
  quoteRequestV2,
} from "../src/mail/quote-request-v2.js";

const RECEIVED = new Date("2026-12-08T01:00:00.000Z");
const ids = process.argv.includes("--ids");
const sets = (["dev", "heldout", "blind2", "blind3", "reported", "inbox"] as const).filter(
  (set) => {
    try {
      scoreRequestCases(set, { shortlist: () => false, reads: () => false });
      return true;
    } catch {
      return false;
    }
  },
);

/** The reader as readRequest calls it for a sender who is not a known customer. */
const readsAsMain = (item: RequestCase) => {
  const request = classifyCustomerRequest(item.body || item.subject, RECEIVED, "Asia/Seoul", true);
  return request !== null && (request.kind === "undated" || request.due.quote);
};

const main: RequestPipeline = {
  shortlist: (item) => shortlisted(item, QUOTE_BODY_SEARCH_TERMS, QUOTE_SHORT_SEARCH_TERMS),
  reads: readsAsMain,
};

function table(title: string, pipeline: RequestPipeline, sets_: readonly RequestCaseSet[]) {
  const scores = sets_.flatMap((set) => scoreRequestCases(set, pipeline));
  console.log(`\n${title}`);
  console.log(requestScoreTable(scores));
  if (!ids) return;
  for (const score of scores) {
    if (score.set === "heldout" || score.set === "blind2" || score.set === "blind3") continue;
    if (score.missed.length)
      console.log(`${score.set}/${score.lang} missed: ${score.missed.join(" ")}`);
    if (score.wronglyListed.length) {
      console.log(`${score.set}/${score.lang} WRONGLY LISTED: ${score.wronglyListed.join(" ")}`);
    }
  }
}

table("main (every flag unset)", main, sets);
const withFlag: RequestPipeline = {
  shortlist: (item) => shortlisted(item, QUOTE_BODY_SEARCH_TERMS_V2, QUOTE_SHORT_SEARCH_TERMS_V2),
  reads: (item) => readsAsMain(item) || quoteRequestV2(item.subject, item.body) !== null,
};
table("QUOTE_REQUEST_V2_ENABLED (wider shortlist, second reader)", withFlag, sets);
