/**
 * Prints the quote-request benchmark without a model: of the made-up mails
 * that ask the business for a price, how many pass the database shortlist and
 * how many main's reader then reads, per language and fixture set, for main at
 * 567a464 and for this tree with QUOTE_REQUEST_MODEL_READ_ENABLED unset and
 * set. With the flag set the shortlist is the wider one; the reader column is
 * main's alone, i.e. what Today lists before the model has answered. What the
 * model adds is measured by bench:quote-request:model, which needs a key.
 *
 *   pnpm --filter @klorn/api bench:quote-request            # the tables
 *   pnpm --filter @klorn/api bench:quote-request --ids      # plus failing ids of opened sets
 *
 * No database, network or model is used.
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
import { QUOTE_REQUEST_MODEL_READ_FLAG } from "../src/mail/quote-request-model-read.js";

const ids = process.argv.includes("--ids");
const OPENED = new Set<string>(["dev", "blind1", "blind2", "reported"]);
const USER = "bench-user";

function table(title: string, pipeline: Parameters<typeof scoreRequestCases>[1]) {
  const scores = REQUEST_CASE_SETS.flatMap((set) => scoreRequestCases(set, pipeline));
  console.log(`\n${title}\n${requestScoreTable(scores)}`);
  if (!ids) return;
  for (const score of scores) {
    if (!OPENED.has(score.set)) continue;
    if (score.missed.length)
      console.log(`  missed ${score.set}/${score.lang}:`, score.missed.join(" "));
    if (score.falseListings.length) {
      console.log(`  falsely listed ${score.set}/${score.lang}:`, score.falseListings.join(" "));
    }
  }
}

table("main at 567a464", mainPipeline);
delete process.env[QUOTE_REQUEST_MODEL_READ_FLAG];
table("this tree, flag unset (default)", currentPipeline(USER));
process.env[QUOTE_REQUEST_MODEL_READ_FLAG] = "true";
table(
  `this tree, ${QUOTE_REQUEST_MODEL_READ_FLAG}=true, before any model answer`,
  currentPipeline(USER),
);
