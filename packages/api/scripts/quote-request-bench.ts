/**
 * Prints the quote-request benchmark: of the made-up mails that ask the
 * business for a price, how many Today would list (recall), and of those that
 * do not, how many it would list anyway (false-listing rate), per language and
 * fixture group (dev, blind1, blind2, heldout, mixed, reported). A mail is listed only when it
 * passes both stages: the database shortlist and the text reader.
 *
 *   pnpm --filter @klorn/api bench:quote-request            # the tables
 *   pnpm --filter @klorn/api bench:quote-request --ids      # plus failing ids, held-out aside
 *   pnpm --filter @klorn/api bench:quote-request --ids-all  # plus held-out ids (unblinds them)
 *
 * Tables: main's logic at 567a464, then this tree with the flag unset (the
 * default) and with QUOTE_REQUEST_WIDE_ENABLED. No database, network or model
 * is used; the model read (QUOTE_REQUEST_MODEL_READ_ENABLED) is measured apart.
 */

import {
  REQUEST_CASE_SETS,
  requestScoreTable,
  scoreRequestCases,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import {
  currentPipeline,
  mainPipeline,
} from "../src/__tests__/fixtures/quote-request/pipelines.js";
import { QUOTE_REQUEST_WIDE_FLAG } from "../src/mail/quote-request-wide.js";

const all = process.argv.includes("--ids-all");
const ids = all || process.argv.includes("--ids");
const USER = "bench-user";

function table(title: string, pipeline: Parameters<typeof scoreRequestCases>[1]) {
  const scores = REQUEST_CASE_SETS.flatMap((set) => scoreRequestCases(set, pipeline));
  console.log(`\n${title}\n${requestScoreTable(scores)}`);
  if (!ids) return;
  for (const score of scores) {
    if (score.set === "heldout" && !all) continue;
    if (score.missed.length)
      console.log(`  missed ${score.set}/${score.lang}:`, score.missed.join(" "));
    if (score.falseListings.length) {
      console.log(`  falsely listed ${score.set}/${score.lang}:`, score.falseListings.join(" "));
    }
  }
}

table("main at 567a464", mainPipeline);
delete process.env[QUOTE_REQUEST_WIDE_FLAG];
table("this tree, flag unset (default)", currentPipeline(USER));
process.env[QUOTE_REQUEST_WIDE_FLAG] = "true";
table(`this tree, ${QUOTE_REQUEST_WIDE_FLAG}=true`, currentPipeline(USER));
