/**
 * Prints the quote-delivery detector's benchmark table (recall on replies that
 * deliver a quote, false-removal rate on replies that do not), per language,
 * for every fixture group (dev, heldout, reported, adversarial, stress).
 *
 *   pnpm --filter @klorn/api bench:quote-delivery            # the table
 *   pnpm --filter @klorn/api bench:quote-delivery --ids      # plus the ids that fail, held-out aside
 *   pnpm --filter @klorn/api bench:quote-delivery --ids-all  # plus held-out ids (unblinds them)
 *
 * Four tables: main's detector at 513db23, then this one with both flags unset
 * (the default), with QUOTE_EVIDENCE_V2_ENABLED, and with QUOTE_PRICE_EVIDENCE_ENABLED too.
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
import { deliversQuote as mainDeliversQuote } from "../src/__tests__/fixtures/quote-delivery/main-513db23.js";
import { deliversQuote } from "../src/mail/gmail-quote-delivery.js";

const SETS = ["dev", "heldout", "reported", "adversarial", "stress"] as const;
const all = process.argv.includes("--ids-all");
const ids = all || process.argv.includes("--ids");
const USER = "bench-user";
const quiet = console.log;

function table(title: string, detect: Parameters<typeof scoreQuoteCases>[1], listMisses: boolean) {
  console.log = () => {};
  const scores = SETS.flatMap((set) => scoreQuoteCases(set, detect));
  console.log = quiet;
  console.log(`\n${title}`);
  console.log(quoteScoreTable(scores));
  if (!ids) return;
  for (const score of scores) {
    if (score.set === "heldout" && !all) continue;
    if (score.missed.length && listMisses) {
      console.log(`${score.set}/${score.lang} missed: ${score.missed.join(" ")}`);
    }
    if (score.falseRemovals.length) {
      console.log(`${score.set}/${score.lang} WRONGLY REMOVED: ${score.falseRemovals.join(" ")}`);
    }
  }
}

function withFlags(v2: boolean, price: boolean) {
  return (message: Parameters<typeof deliversQuote>[0]) => {
    process.env.QUOTE_EVIDENCE_V2_ENABLED = v2 ? "true" : "";
    process.env.QUOTE_PRICE_EVIDENCE_ENABLED = price ? "true" : "";
    return deliversQuote(message, USER);
  };
}

table("main at 513db23", mainDeliversQuote, false);
table("this branch, both flags unset (the default)", withFlags(false, false), false);
table("this branch, QUOTE_EVIDENCE_V2_ENABLED", withFlags(true, false), false);
table(
  "this branch, QUOTE_EVIDENCE_V2_ENABLED + QUOTE_PRICE_EVIDENCE_ENABLED",
  withFlags(true, true),
  true,
);
