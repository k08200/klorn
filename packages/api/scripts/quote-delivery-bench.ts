/**
 * Prints the quote-delivery detector's benchmark table (recall on replies that
 * deliver a quote, false-removal rate on replies that do not), per language,
 * for every fixture group (dev, heldout, reported, adversarial, stress).
 *
 *   pnpm --filter @klorn/api bench:quote-delivery            # the table
 *   pnpm --filter @klorn/api bench:quote-delivery --ids      # plus the ids that fail, held-out aside
 *   pnpm --filter @klorn/api bench:quote-delivery --ids-all  # plus held-out ids (unblinds them)
 *
 * No database, network or model is used.
 */

import {
  quoteScoreTable,
  scoreQuoteCases,
} from "../src/__tests__/fixtures/quote-delivery/harness.js";
import { deliversQuote } from "../src/mail/gmail-quote-delivery.js";

const scores = (["dev", "heldout", "reported", "adversarial", "stress"] as const).flatMap((set) =>
  scoreQuoteCases(set, deliversQuote),
);
console.log(quoteScoreTable(scores));

const all = process.argv.includes("--ids-all");
if (all || process.argv.includes("--ids")) {
  for (const score of scores) {
    if (score.set === "heldout" && !all) continue;
    if (score.missed.length)
      console.log(`${score.set}/${score.lang} missed: ${score.missed.join(" ")}`);
    if (score.falseRemovals.length) {
      console.log(`${score.set}/${score.lang} WRONGLY REMOVED: ${score.falseRemovals.join(" ")}`);
    }
  }
}
