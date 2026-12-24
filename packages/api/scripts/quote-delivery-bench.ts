/**
 * Prints the quote-delivery detector's benchmark table (recall on replies that
 * deliver a quote, false-removal rate on replies that do not), per language,
 * for every fixture group (dev, heldout, reported, adversarial, stress).
 *
 *   pnpm --filter @klorn/api bench:quote-delivery            # the table
 *   pnpm --filter @klorn/api bench:quote-delivery --ids      # plus the ids that fail, held-out aside
 *   pnpm --filter @klorn/api bench:quote-delivery --ids-all  # plus held-out ids (unblinds them)
 *
 * Two tables: with QUOTE_PRICE_EVIDENCE_ENABLED off (the default) and on.
 * No database, network or model is used.
 */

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
import { quoteDeliveryEvidence } from "../src/mail/gmail-quote-delivery.js";

const SETS = ["dev", "heldout", "reported", "adversarial", "stress"] as const;
const all = process.argv.includes("--ids-all");
const ids = all || process.argv.includes("--ids");

// QUOTE_PRICE_EVIDENCE_ENABLED off (the default): attachment and link evidence
// only. On: a price stated in the body also delivers.
for (const price of [false, true]) {
  const scores = SETS.flatMap((set) =>
    scoreQuoteCases(set, (message) => {
      const evidence = quoteDeliveryEvidence(message);
      return evidence !== null && (price || evidence !== "price");
    }),
  );
  console.log(`\nQUOTE_PRICE_EVIDENCE_ENABLED ${price ? "on" : "off (default)"}`);
  console.log(quoteScoreTable(scores));
  if (!ids) continue;
  for (const score of scores) {
    if (score.set === "heldout" && !all) continue;
    if (score.missed.length && price) {
      console.log(`${score.set}/${score.lang} missed: ${score.missed.join(" ")}`);
    }
    if (score.falseRemovals.length) {
      console.log(`${score.set}/${score.lang} WRONGLY REMOVED: ${score.falseRemovals.join(" ")}`);
    }
  }
}
