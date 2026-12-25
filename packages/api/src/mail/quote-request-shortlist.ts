/**
 * A wider database shortlist of mails that may ask the business for a price,
 * for the model read in quote-request-model-read.ts. It is used only for a
 * user QUOTE_REQUEST_MODEL_READ_ENABLED is open to; everyone else keeps
 * QUOTE_BODY_SEARCH_TERMS and QUOTE_SHORT_SEARCH_TERMS as they are
 * (quote-request-benchmark.test.ts holds that to a frozen copy of main).
 *
 * A shortlist decides nothing: it only names the mails worth reading.
 */

import { escapeLikePattern } from "../db-like.js";
import { QUOTE_BODY_SEARCH_TERMS, QUOTE_SHORT_SEARCH_TERMS } from "./customer-reply-deadline.js";

/** A word with each pair of neighbouring letters swapped ("prcie", "qoute"). */
function transposed(word: string): string[] {
  const out = new Set<string>();
  for (let i = 0; i < word.length - 1; i++) {
    out.add(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2));
  }
  out.delete(word);
  return [...out];
}

/**
 * Body terms added to QUOTE_BODY_SEARCH_TERMS. A bare "price" or "cost" also
 * matches receipts, supplier notices and pitches (PR #2085), so each term is
 * a price word together with the word that makes it a question or a request.
 * Chosen by what each adds on the dev and mixed fixtures: requests found
 * against non-requests let through (the benchmark prints both).
 */
export const WIDE_BODY_SEARCH_TERMS = [
  ...QUOTE_BODY_SEARCH_TERMS,
  // The price word and what it is for, or as the question itself.
  ...["price", "prices", "cost", "rate", "rates"].flatMap((word) => [
    `${word} for`,
    `${word} on`,
    `${word}?`,
  ]),
  "price to",
  "price per",
  "cost to",
  "cost of",
  "cost per",
  "cost each",
  "costs?",
  "per piece",
  "per-piece",
  "per unit",
  "per shirt",
  "pricing",
  // The price word and whose it is.
  ...["the", "a", "your", "unit", "best", "total", "rough"].flatMap((word) => [
    `${word} price`,
    `${word} cost`,
  ]),
  "your rate",
  "your fee",
  // What something costs, as a verb.
  ...["would", "will", "might", "d", "it", "that", "this", "these", "those"].map(
    (word) => `${word} cost`,
  ),
  "cost me",
  "cost us",
  "you charge",
  "u charge",
  "d charge",
  "charge for",
  "charge per",
  "run me",
  "run us",
  "set me back",
  "set us back",
  // The other way to ask a price besides "how much": "what would 50 run",
  // "what do you charge", "what are we looking at".
  "what",
  // Asking for a number.
  "a number",
  "best number",
  "numbers on",
  "figures on",
  "the damage",
  "we talking",
  "looking at",
  "ballpark",
  "your numbers",
  "figure",
  // What it goes for, what the seller gets for it, what the buyer pays.
  "go for",
  "going for",
  "get for",
  "gettin for",
  "want for",
  "we pay",
  "apiece",
  "add up",
  "usually run",
  "costings",
  "cost it",
  // Naming the document or the act.
  "rfq",
  "howmuch",
  "price list",
  "price check",
  "price out",
  "price sheet",
  "rate card",
  "you price",
  "u price",
  "per-",
  // The two words most asked with, with two letters swapped.
  ...transposed("price"),
  ...transposed("quote"),
  "a bid",
  "bid on",
  // Korean: the price words a customer asks with.
  "얼마",
  "얼만",
  "어느 정도",
  "단가",
  "가격",
  "비용",
  "총액",
  // 금액 alone is on every Korean receipt (결제 금액); only as what is asked.
  "금액이",
  "금액을",
  "금액 좀",
  "금액 알",
  "금액 문의",
  "금액 부탁",
  "금액 제시",
  "금액대",
  "금액 자료",
  "금액 안내",
  "어느 선",
  // Spoken and regional forms: 돈이 얼매나, 값이 을매나.
  "돈이",
  "값이",
  "얼매",
  "을매",
  "제안가",
  // What a kind of work costs: 제작비, 작업비, ...
  ...["제작", "작업", "가공", "시공", "공사", "인쇄", "촬영", "설치"].map((work) => `${work}비`),
] as const;

/** Subject and snippet terms added to QUOTE_SHORT_SEARCH_TERMS. */
export const WIDE_SHORT_SEARCH_TERMS = [
  ...new Set([...QUOTE_SHORT_SEARCH_TERMS, ...WIDE_BODY_SEARCH_TERMS]),
] as const;

const contains = (field: string, term: string) => ({
  [field]: { contains: escapeLikePattern(term), mode: "insensitive" as const },
});

export const wideQuoteBodyMatch = {
  OR: WIDE_BODY_SEARCH_TERMS.map((term) => contains("body", term)),
};

export const wideQuoteMatches = (["snippet", "subject"] as const).map((field) => ({
  OR: WIDE_SHORT_SEARCH_TERMS.map((term) => contains(field, term)),
}));
