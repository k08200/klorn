/**
 * Prints the quote-request benchmark: of the made-up mails that ask the
 * business for a price, how many Today would list (recall), and of those that
 * do not, how many it would list anyway (false-listing rate), per language and
 * fixture group (dev, heldout, mixed, reported). A mail is listed only when it
 * passes both stages: the database shortlist and the text reader.
 *
 *   pnpm --filter @klorn/api bench:quote-request            # the tables
 *   pnpm --filter @klorn/api bench:quote-request --ids      # plus failing ids, held-out aside
 *   pnpm --filter @klorn/api bench:quote-request --ids-all  # plus held-out ids (unblinds them)
 *
 * Table: main's logic at 567a464. No database, network or model is used.
 */

import {
  REQUEST_CASE_SETS,
  requestScoreTable,
  scoreRequestCases,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import { mainPipeline } from "../src/__tests__/fixtures/quote-request/pipelines.js";

const all = process.argv.includes("--ids-all");
const ids = all || process.argv.includes("--ids");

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
