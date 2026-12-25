/**
 * A wider reading of "is this customer asking us for a price?", for mails the
 * reader in customer-reply-deadline.ts does not recognise, and a wider
 * database shortlist to go with it.
 *
 * Everything here ships dark behind QUOTE_REQUEST_WIDE_ENABLED: OFF by
 * default, cohort-capable (`cohort` + ROLLOUT_COHORT_USER_IDS), read per call.
 * With it unset neither the shortlist nor the reader changes
 * (quote-request-benchmark.test.ts holds both to a frozen copy of main).
 *
 * The main reader matches whole sentences against known request shapes, so a
 * request written another way is missed. This one reads the mail by what it
 * is, not by its wording:
 *
 *   1. An ASK: a sentence that asks for a price. Either it names the document
 *      (a quote, an estimate), or it asks what something costs, or it is a
 *      price word standing alone as a question ("Total cost?").
 *   2. A DIRECTION: the ask must run from the sender to the reader. The same
 *      words run the other way when the sender offers a price ("I can send
 *      you a quote"), talks about one that exists ("the quote you sent"),
 *      haggles over it, or asks about money already charged. Those sentences
 *      are never asks.
 *   3. A JOB: an ask that does not name a quote must be tied to work: it is
 *      put to the reader ("can you", "your", "send me"), or the mail or its
 *      subject names shop work or a counted item, or the mail is nothing but
 *      the question. Each of these adds weight; the ask counts at
 *      ASK_THRESHOLD.
 *
 * A mail this reader accepts is an undated quote request. Listing a mail that
 * is not a request is the costlier error, so a sentence with any doubt about
 * its direction is dropped; the model read (quote-request-model-read.ts) is
 * the second chance for what is dropped here.
 */

import { featureOpenTo } from "../config.js";
import { escapeLikePattern } from "../db-like.js";
import {
  type CustomerRequest,
  classifyCustomerRequest,
  QUOTE_BODY_SEARCH_TERMS,
  QUOTE_SHORT_SEARCH_TERMS,
} from "./customer-reply-deadline.js";

export const QUOTE_REQUEST_WIDE_FLAG = "QUOTE_REQUEST_WIDE_ENABLED";

export function quoteRequestWideOpenTo(userId: string | undefined): boolean {
  return userId !== undefined && featureOpenTo(userId, [QUOTE_REQUEST_WIDE_FLAG]);
}

// ── The shortlist ─────────────────────────────────────────────────────

/**
 * Body terms added to QUOTE_BODY_SEARCH_TERMS. A bare "price" or "cost" also
 * matches receipts, supplier notices and pitches (PR #2085), so each term is
 * a price word together with the word that makes it a question or a request.
 * Chosen by what each adds on the dev and mixed fixtures: requests found
 * against non-requests let through (the benchmark prints both).
 */
/** A word with each pair of neighbouring letters swapped ("prcie", "qoute"). */
function transposed(word: string): string[] {
  const out = new Set<string>();
  for (let i = 0; i < word.length - 1; i++) {
    out.add(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2));
  }
  out.delete(word);
  return [...out];
}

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

// ── The reader ────────────────────────────────────────────────────────

const MAX_OWN_TEXT = 8_000;
const MAX_SENTENCE = 500;
const MAX_SENTENCES = 80;

/** Where the sender's own words end and an earlier message begins. */
const EARLIER_MESSAGE =
  /^(?:\s*>|\s*On .+ wrote:\s*$|.*(?:님이|에) 작성(?:한 메시지)?:\s*$|\s*-{2,}\s*(?:Original Message|Forwarded message|전달된 메시지|원본 메시지|원본 메일)|\s*(?:From|Sent|보낸 사람|보낸사람|보낸 날짜)\s*:)/im;

const MASS_MAIL =
  /unsubscribe|opt[-\s]out|view\s+(?:this\s+)?(?:email\s+)?in\s+(?:your\s+)?browser|수신\s*거부/i;

interface Sentence {
  /** As written, whitespace collapsed. */
  text: string;
  /** Lower case, straight apostrophes. */
  low: string;
  question: boolean;
}

/** Price words typed with two letters swapped, read as the word meant. */
const MISTYPED = new Map(
  ["price", "prices", "pricing", "quote", "quotes", "estimate"].flatMap((word) =>
    transposed(word).map((typo) => [typo, word] as const),
  ),
);

function sentencesOf(text: string): Sentence[] {
  const own = text.slice(0, MAX_OWN_TEXT).split(EARLIER_MESSAGE, 1)[0] ?? "";
  return own
    .split(/\r?\n+|(?<=[!?。！？;])\s+|(?<=[^\d\s.]\.)\s+/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, MAX_SENTENCES)
    .map((part) => {
      const sentence = part.slice(0, MAX_SENTENCE);
      return {
        text: sentence,
        low: sentence
          .toLowerCase()
          .replace(/[’‘`]/g, "'")
          .replace(/[a-z]{5,8}/g, (word) => MISTYPED.get(word) ?? word),
        question: /[?？]\s*$/.test(sentence),
      };
    });
}

const re = (source: string) => new RegExp(source, "i");

// English ---------------------------------------------------------------

/** The document a customer asks for by name. */
const DOC = "(?:quotes?|quotations?|estimates?|rfqs?|bids?)";
const MONEY =
  "(?:prices?|pricing|costs?|costings?|rates?|fees?|charges?|expense|ballpark|totals?|per[-\\s]?(?:piece|unit|shirt|item|head|person)(?:\\s+(?:price|cost))?)";
const ANY = `(?:${DOC}|${MONEY}|price\\s*list|rate\\s*card|price\\s*sheet|figures?|numbers?)`;
/** Up to three describing words between a determiner and the price word. */
const DESCRIBED = "(?:(?:a|an|the|your|ur|some|any|that|those)\\s+)?(?:[\\w-]+\\s+){0,3}?";
const YOU = "(?:you|u|ya|y'?all|you\\s+guys|someone|anyone)";
const PLEASE = "(?:please|pls|plz|kindly)";
const HAND_OVER =
  "(?:send|give|get|shoot|email|e-mail|text|provide|share|forward|fax|drop|work\\s+up|put\\s+together|prepare|draw\\s+up|write\\s+up|do|offer)";
const RECEIVE =
  "(?:get|have|request|receive|see|obtain|grab|know|find\\s+out|hear|ask\\s+(?:for|about))";
const TELL =
  "(?:let\\s+(?:me|us)\\s+know|tell\\s+(?:me|us)|advise(?:\\s+(?:me|us))?|give\\s+(?:me|us)\\s+an?\\s+(?:rough\\s+)?idea|an?\\s+idea\\s+of|wondering|curious|any\\s+idea|do\\s+you\\s+know|to\\s+know|inform\\s+(?:me|us)|(?:some|a|any)\\s+notion\\s+of|work\\s+out|trying\\s+to\\s+(?:figure|find)\\s+out)";
const COST_VERB =
  "(?:cost|costs|charge|run|go\\s+for|be|come\\s+(?:out\\s+)?to|set\\s+(?:me|us)\\s+back)";

/**
 * How much an ask weighs before its direction and its job are counted:
 * "doc" names a quote or estimate and asks for it (stands alone); "strong"
 * asks the reader to hand a price over or to say what something costs;
 * "money" is a price question ("how much", "what's the rate"); "bare" is a
 * price word alone as a question or plea.
 */
type AskKind = "doc" | "strong" | "money" | "bare";

interface AskPattern {
  kind: AskKind;
  pattern: RegExp;
}

const ask = (kind: AskKind, source: string): AskPattern => ({ kind, pattern: re(source) });

const START = `^(?:(?:hi|hey|hello|yo|ok|okay|so|and|also|yes|yeah|great|thanks|then|well)\\b[\\w\\s]{0,20}?[,.!-]?\\s+)?(?:${PLEASE}\\s+|just\\s+)?`;
/** "can you", with room for "also", "come take a look and", ... before the verb. */
const CAN_YOU = `\\b(?:can|could|would|will)\\s+${YOU}\\b[^.?!]{0,50}?\\b`;
const OVER = "(?:(?:me|us|over|back|along|across)\\s+){0,2}";
/** What something costs, as a clause: "what 150 tees would cost", "how much it'd run us". */
const WHAT_IT_COSTS = `\\b(?:what|how\\s*much)\\b[^.?!]{0,80}?\\b(?:costs?|charge|runs\\b|run(?=\\s+(?:me|us|with\\s+you|[?.,]|$))|owe|sting|go(?:es|ing)?\\s+for|(?:want|get|gettin'?|getting|take)\\s+for|(?:be\\s+)?(?:paying|spending)|pay\\b|adds?\\s+up\\s+to|add\\s+to\\s+the\\s+(?:bill|total|price|cost|order)|apiece|(?:be|'m|'re|am|are)\\s+in\\s+for|comes?\\s+(?:out\\s+)?to|set\\s+(?:me|us)\\s+back|hit\\s+(?:me|us)\\s+for|set\\s+aside|budget\\s+for)\\b`;

const EN_ASKS: readonly AskPattern[] = [
  // "can you send me a quote", "would you be able to put together an estimate".
  ask("doc", `${CAN_YOU}${HAND_OVER}\\s+${OVER}${DESCRIBED}${DOC}\\b`),
  ask("strong", `${CAN_YOU}${HAND_OVER}\\s+${OVER}${DESCRIBED}${ANY}\\b`),
  // "please send a quote", "send me a price", "shoot me your best number".
  ask("doc", `${START}${HAND_OVER}\\s+${OVER}${DESCRIBED}${DOC}\\b`),
  ask("doc", `\\b${HAND_OVER}\\s+(?:me|us)\\s+(?:(?:over|back|along)\\s+)?${DESCRIBED}${DOC}\\b`),
  ask(
    "strong",
    `\\b${HAND_OVER}\\s+(?:me|us)\\s+(?:(?:over|back|along)\\s+)?${DESCRIBED}${ANY}\\b`,
  ),
  ask("strong", `\\b${PLEASE}\\s+${HAND_OVER}\\s+${OVER}${DESCRIBED}${ANY}\\b`),
  ask(
    "strong",
    `\\b(?:would\\s+you\\s+mind|mind)\\s+(?:sending|giving|providing|emailing|sharing|working\\s+up|putting\\s+together)\\s+${OVER}${DESCRIBED}${ANY}\\b`,
  ),
  ask("strong", `\\b${ANY}\\s+${YOU}\\s+(?:can|could)\\s+${HAND_OVER}\\b`),
  ask(
    "strong",
    `\\b(?:throw|toss|work|run|crunch)\\b[^.?!]{0,20}?\\b(?:a\\s+number|the\\s+numbers|numbers|a\\s+figure|figures)\\b`,
  ),
  // "quote" and "price" as the verb.
  ask("doc", `${CAN_YOU}(?:quote|price)\\b(?!\\s*-?\\s*(?:match|list|sheet|is|was))`),
  ask("doc", `${START}(?:quote|price)\\s+(?:me|us|this|these|that|it|the|out|up|for|on|\\d|:)`),
  ask("doc", `\\b${PLEASE}\\s+(?:quote|price)\\b(?!\\s*-?\\s*(?:match|list|sheet))`),
  ask("doc", `\\b(?:need|want|like|get|have)\\s+(?:[\\w-]+\\s+){1,5}?(?:quoted|priced)\\b`),
  // "can I get a quote", "I'd like an estimate", "we need pricing", "I must collect pricing".
  ask(
    "doc",
    `\\b(?:can|could|may|might)\\s+(?:i|we)\\s+(?:${PLEASE}\\s+|possibly\\s+|also\\s+|just\\s+)?${RECEIVE}\\s+${DESCRIBED}${DOC}\\b`,
  ),
  ask(
    "strong",
    `\\b(?:can|could|may|might)\\s+(?:i|we)\\s+(?:${PLEASE}\\s+|possibly\\s+|also\\s+|just\\s+)?${RECEIVE}\\s+${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "doc",
    `\\b(?:i|we)(?:'d|\\s+would)\\s+(?:really\\s+|also\\s+)?(?:like|love|appreciate|need)\\s+(?:to\\s+${RECEIVE}\\s+)?${DESCRIBED}${DOC}\\b`,
  ),
  ask(
    "strong",
    `\\b(?:i|we)(?:'d|\\s+would)\\s+(?:really\\s+|also\\s+)?(?:like|love|appreciate|need)\\s+(?:to\\s+${RECEIVE}\\s+)?${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "doc",
    `\\b(?:i|we)\\s+(?:just\\s+|also\\s+|still\\s+|must\\s+|have\\s+to\\s+|need\\s+to\\s+)?(?:need|want|wanted|require|collect|gather)\\s+(?:to\\s+${RECEIVE}\\s+)?${DESCRIBED}${DOC}\\b`,
  ),
  ask(
    "strong",
    `\\b(?:i|we)\\s+(?:just\\s+|also\\s+|still\\s+|must\\s+|have\\s+to\\s+|need\\s+to\\s+)?(?:need|want|wanted|require|collect|gather)\\s+(?:to\\s+${RECEIVE}\\s+)?${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "doc",
    `\\b(?:looking|hoping|trying|wanting|writing|reaching\\s+out|emailing|contacting\\s+you|after|seeking|requesting)\\s+(?:for\\s+|to\\s+${RECEIVE}\\s+)?${DESCRIBED}${DOC}\\b`,
  ),
  ask(
    "strong",
    `\\b(?:looking|hoping|trying|wanting|writing|reaching\\s+out|emailing|contacting\\s+you|seeking|requesting)\\s+(?:for\\s+|to\\s+${RECEIVE}\\s+)${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "strong",
    `\\b(?:interested\\s+in|inquir(?:ing|e|y)\\s+(?:about|on|regarding|into)|enquir(?:ing|e|y)\\s+(?:about|on)|asking\\s+(?:about|for)|a\\s+(?:quick\\s+)?question\\s+(?:about|on|regarding))\\s+(?:getting\\s+|receiving\\s+)?${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "strong",
    `\\binterested\\s+in\\b[^.?!]{0,80}?\\b(?:the|your|a)\\s+(?:[\\w-]+\\s+){0,2}?${MONEY}\\b`,
  ),
  ask("strong", `\\b(?:seeking|requesting|after)\\s+${DESCRIBED}${ANY}\\b`),
  ask(
    "doc",
    `${START}(?:need|needed|want|requesting|seeking|looking\\s+for|after)\\s+${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "doc",
    `\\b${DOC}\\b[^.?!]{0,40}?\\bwould\\s+be\\s+(?:much\\s+|greatly\\s+|really\\s+)?(?:appreciated|great|helpful|ideal|welcome)\\b`,
  ),
  ask(
    "doc",
    `\\b(?:wants?|needs?|asked\\s+for)\\s+(?:a\\s+number|numbers|a\\s+figure|figures|pricing|a\\s+quote|an\\s+estimate)\\b`,
  ),
  // "still waiting on a price", "asked to gather costs", "collecting bids".
  ask(
    "doc",
    `\\bwait(?:ing)?\\s+(?:on|for)\\s+(?:a|an|the|your|that)\\s+(?:[\\w-]+\\s+){0,2}?${ANY}\\b`,
  ),
  ask(
    "doc",
    `\\b(?:asked|required|need|have|must|trying|looking|like|love)\\s+to\\s+(?:obtain|collect|gather|get|receive|compare|see)\\s+${DESCRIBED}${ANY}\\b`,
  ),
  ask(
    "doc",
    `\\b(?:collecting|gathering|obtaining|getting|comparing)\\s+${DESCRIBED}(?:${DOC}|pricing|prices|costs|costings)\\b`,
  ),
  ask("strong", `${CAN_YOU}cost\\s+(?:it|this|that|them|these|those)\\b`),
  // A formal invitation: "invites your firm to submit pricing".
  ask(
    "doc",
    `\\b(?:invit(?:es?|ed|ing)|request(?:s|ed|ing)?|ask(?:s|ed|ing)?)\\s+(?:your\\s+(?:firm|company|business)|you|vendors|suppliers|bidders)\\s+to\\s+(?:submit|provide|send|furnish)\\s+${DESCRIBED}${ANY}\\b`,
  ),
  // "come out and bid on redoing the bathroom".
  ask(
    "doc",
    `\\b(?:come|stop|swing|pop)\\s+(?:out|by|round|over)\\b[^.?!]{0,30}\\b(?:bid|quote|price|estimate)\\b`,
  ),
  ask("strong", `\\b(?:come|get)\\s+back\\s+to\\s+(?:me|us)\\s+with\\s+${DESCRIBED}${ANY}\\b`),
  ask("strong", `\\b(?:some|an?|any|rough)\\s+idea\\s+(?:of|on|about)\\s+${DESCRIBED}${ANY}\\b`),
  // "let me know the cost", "wondering what 50 shirts would run", "a sense of what you charge".
  ask(
    "strong",
    `\\b(?:${TELL}|${HAND_OVER}|a\\s+sense\\s+of|${CAN_YOU})\\b[^.?!]{0,50}?${WHAT_IT_COSTS}`,
  ),
  ask("strong", `\\b${TELL}\\s+(?:(?:on|of|about|for|what)\\s+)?${DESCRIBED}${ANY}\\b`),
  // "how much ...", "what would 200 flyers cost", "what do you charge".
  ask(
    "money",
    "\\bhow\\s*much\\s*(?:would|will|wud|should|do|does|is|are|for|to|per|each|extra|more|it|they|you|u|and|n\\b|&|a\\b|an\\b|\\d|ea\\b|if|on|total|all|money|[?.,]|$)",
  ),
  ask("money", "\\bhow\\s+many\\s+(?:dollars|bucks|quid|pounds)\\b"),
  // The reader's own price, asked outright: "what do you charge", "what's your rate".
  ask(
    "strong",
    `\\bwhat(?:'?ll|'?d)?\\s+(?:(?:do|would|will|did)\\s+)?${YOU}\\s+(?:guys\\s+)?(?:usually\\s+|normally\\s+|typically\\s+)?(?:charge|want|get|gettin'?|getting|take)\\b`,
  ),
  ask(
    "strong",
    `\\bwhat(?:'?s|\\s+is|\\s+are|\\s+would\\s+be)\\s+(?:your|ur)\\s+(?:[\\w-]+\\s+){0,3}?${MONEY}\\b`,
  ),
  ask(
    "strong",
    `\\bwhat\\s+(?:are|r)\\s+${YOU}\\s+(?:guys\\s+)?(?:gonna|going\\s+to)\\s+(?:charge|want|need|ask)\\b`,
  ),
  ask(
    "strong",
    `\\bwhat\\s+(?:can|could|would|will)\\s+${YOU}\\s+do\\s+(?:it|them|that|this|these|those|the\\s+\\w+|\\d+\\s+\\w+)\\s+for\\b`,
  ),
  ask("money", WHAT_IT_COSTS),
  // "what they'd be at 250", "what it would be in plywood".
  ask(
    "money",
    "\\bwhat\\s+(?:it|that|this|those|these|they)(?:'d|'ll|\\s+would|\\s+will)\\s+be\\s*(?:[?.,]|$|(?:at|for|in|with|per|each|if|now|all)\\b)",
  ),
  ask(
    "money",
    "\\bwhat\\s+(?:would|will|'d)\\s+(?:it|that|this|those|these|they|yours|the\\s+total|all\\s+(?:of\\s+)?(?:that|this))\\s+be\\b(?!\\s+like)",
  ),
  ask(
    "money",
    "\\bwhat\\s+(?:are|is)\\s+(?:they|these|those|it)\\s+(?:apiece|each|per\\b|going\\s+for)",
  ),
  ask(
    "money",
    `\\bwhat(?:'?s|\\s+is|\\s+are)?\\s+(?:it|that|this|these|those|they)\\s+(?:gonna|going\\s+to)\\s+(?:cost|run|be|set\\s+(?:me|us)\\s+back)\\b`,
  ),
  // "what's your rate for ...", "what kind of price".
  ask(
    "money",
    `\\bwhat(?:'?s|\\s+is|\\s+are|\\s+would\\s+be|\\s+will\\s+be|\\s+would|\\s+kind\\s+of|\\s+sort\\s+of)?\\s+(?:(?:the|your|ur|a|an)\\s+)?(?:[\\w-]+\\s+){0,3}?${MONEY}\\b`,
  ),
  ask(
    "money",
    `\\b(?:do|does)\\s+${YOU}\\s+(?:guys\\s+)?have\\s+(?:(?:a|an|any|your|some)\\s+)?(?:[\\w-]+\\s+){0,2}?(?:price\\s*list|pricing|rate\\s*card|rate\\s*sheet|price\\s*sheet|prices|rates)\\b`,
  ),
  // A question about a price word and what it is for: "... the unit price on totes?".
  ask(
    "money",
    `\\b(?:the|a|an|your|any|some|rough|unit|total)\\s+(?:[\\w-]+\\s+){0,2}?(?:${MONEY}|${DOC})\\s+(?:on|for|to|per)\\b[^.!]*\\?$`,
  ),
  // A question that ends on the price word: "any thoughts on cost?", "per shirt?".
  ask(
    "bare",
    `\\b(?:on|about|for|re|regarding|of|and|the|your|what)\\s+(?:the\\s+)?(?:rough\\s+|total\\s+|unit\\s+)?${MONEY}\\s*\\?$`,
  ),
  ask(
    "bare",
    "^(?:and\\s+|so\\s+)?(?:per|each|a)\\s+(?:shirt|piece|unit|head|person|item|sign|copy|set|hour|day|plate)\\s*\\?$",
  ),
  // The price word standing alone: "Total cost?", "Quote please for 200 tickets", "RFQ: ...".
  ask(
    "bare",
    `^(?:(?:rough|quick|ballpark|best|total|final|unit|bulk|group|wholesale|price|written)\\s+)*(?:quote|quotation|estimate|price|pricing|cost|rate|rfq|bid|total)s?(?:\\s+(?:request|requested|inquiry|enquiry|needed|wanted|check|${PLEASE}))*\\s*(?:[:–—-]|\\?|for\\b|on\\b|to\\b|$)`,
  ),
];

/** Asking for a price without a price word. Counts only beside a job. */
const EN_SLANG = re(
  [
    "what(?:'?s|\\s+is)\\s+the\\s+damage",
    "(?:your|ur)\\s+best\\s+(?:number|price|deal|offer)",
    "what\\s+(?:are|would|will)\\s+(?:we|i)\\s+(?:be\\s+)?(?:looking|talking)\\s+(?:at|about)",
    "what\\s+(?:am|are)\\s+(?:i|we)\\s+looking\\s+at",
    "how\\s+much\\s+(?:are\\s+)?we\\s+talking",
    "what(?:'?ll|\\s+will|\\s+would|'d)\\s+(?:it|that|this)\\s+(?:run|take|be)\\b",
    "what\\s+(?:do|would)\\s+(?:i|we)\\s+(?:need\\s+to\\s+)?(?:budget|bring|pay)\\b",
    "name\\s+your\\s+price",
    "\\b(?:the|your)\\s+damage\\b",
    "what(?:'?s|\\s+is)\\s+the\\s+(?:ticket|tab|extra|upcharge|surcharge|hit)\\b",
    "what\\s+(?:sort\\s+of\\s+|kind\\s+of\\s+)?(?:figure|number|total|amount)\\s+(?:are|would|will)\\s+(?:we|i)\\s+(?:be\\s+)?(?:looking|talking)",
    "ballpark\\s+(?:me|us|it|this|that)\\b|^ballpark\\s*\\?$",
    "(?:are\\s+)?we\\s+talking\\b",
    "hit\\s+(?:me|us)\\s+for\\b",
    "what(?:'?s|\\s+is)\\s+(?:the\\s+)?(?:bottom\\s+line|all[-\\s]in)",
  ].join("|"),
);

/**
 * Sentences where the price runs another way: the sender offers one, speaks
 * of one that exists, haggles, asks about money already charged, or means
 * something that is no price at all.
 */
const EN_NOT_AN_ASK = re(
  [
    // The sender is the seller.
    "\\b(?:we|i)\\s*(?:can|could|would|will|'ll|'d)?\\s+(?:also\\s+|gladly\\s+|happily\\s+|be\\s+happy\\s+to\\s+|love\\s+to\\s+|like\\s+to\\s+)?(?:offer|provide|beat|guarantee|speciali[sz]e|quote\\s+you|(?:bid|quote)\\s+on|charge(?!d))\\b",
    "\\b(?:our|my)\\s+(?:[\\w-]+\\s+)?(?:prices?|pricing|rates?|quotes?|estimates?|fees?|numbers|figures|price\\s*list)\\b|\\bwe\\s+charge\\b",
    "\\bfree\\s+(?:quote|estimate|consultation|sample|audit|trial)",
    "\\b(?:happy|glad|pleased)\\s+to\\s+(?:run|send|give|provide|quote|price|work|put|prepare|share|offer)\\b|\\b(?:i|we)(?:'ll|\\s+will|\\s+can|\\s+could)\\s+(?:[\\w-]+\\s+)?(?:run|send|give|provide|quote|price|work\\s+up|put\\s+together|prepare|share)\\b|\\b(?:want|like)\\s+me\\s+to\\b|\\b(?:should|shall)\\s+i\\s+(?:send|quote|price|run|prepare|put|get\\s+you)\\b",
    `\\b(?:${DOC}|proposal|pricing|prices?|numbers)\\s+(?:i|we)\\s+(?:sent|gave|emailed|quoted|provided|put\\s+together)\\b`,
    "no[-\\s]obligation",
    "\\b(?:send|give|get|offer|email|shoot|prepare|quote|provide)\\s+(?:you|u|ya)\\b",
    "\\bsave\\s+(?:you|up\\s+to|\\d)|\\b(?:lower|cut|reduce)\\s+your\\b|your\\s+(?:current|existing)\\s+(?:provider|processor|supplier|vendor|plan|rates?|insurance|carrier|setup|system|website)\\b|special\\s+offer|limited\\s+time|schedule\\s+a\\s+(?:call|demo)|book\\s+a\\s+(?:call|demo)",
    // A price that already exists.
    `\\b(?:${DOC}|invoice|order)\\s*(?:#|no\\.?|number)?\\s*\\d{2,}`,
    `\\b(?:the|your|that|this|ur|my|our)\\s+(?:[\\w-]+\\s+)?${DOC}\\s+(?:you|u|we|i|that|which|from|is|was|looks?|seems?|sounds?|works?|came|expires?|includes?|has|had|still)\\b`,
    "\\b(?:thanks?|thank\\s+you|thx|ty|appreciate)\\b[^.!?]{0,30}\\b(?:for|on)\\s+(?:the|your|sending|getting|that)\\b",
    `\\b(?:received|got|reviewed|saw|seen|read|looked\\s+(?:at|over)|went\\s+over|approv(?:e|ed|ing)|accept(?:ed|ing)?|signed|declin(?:e|ed|ing)|reject(?:ed)?|go(?:ing)?\\s+(?:ahead\\s+)?with|proceed(?:ing)?\\s+with|pass(?:ing)?\\s+on|compar(?:e|ing)|forward(?:ing|ed)?|sign\\s+off\\s+on|pick(?:ed)?|chose|chosen|selected|decided\\s+on|hold|honou?r)\\s+(?:the|your|that|this|ur|their|his|her)\\s+(?:[\\w-]+\\s+)?${ANY}\\b`,
    "\\b(?:you|u|they|he|she)\\s+(?:quoted|sent|gave|emailed|priced|charged)\\b|\\bquoted\\s+(?:price|amount|rate|me|us)\\b|\\b(?:as|per|than)\\s+(?:the\\s+|your\\s+)?(?:quoted?|estimate)\\b",
    `(?:attach(?:ed|ing)|enclosed|here(?:'s|\\s+is|\\s+are)|please\\s+find|below\\s+(?:is|are))\\b[^.!?]{0,40}\\b(?:${DOC}|price\\s*list|pricing|invoice|proposal|rate\\s*card|catalog(?:ue)?|price\\s*sheet)\\b`,
    `\\b(?:${DOC}|price\\s*list|pricing\\s+sheet|invoice|proposal)\\s+(?:is\\s+|are\\s+)?(?:attached|enclosed|below)\\b`,
    // Haggling over one.
    "\\btoo\\s+(?:high|expensive|steep|pricey)\\b|\\btoo\\s+much(?!\\s+(?:trouble|to\\s+ask|bother|hassle))\\b|\\b(?:price|rate)\\s*-?\\s*match|\\bbeat\\s+(?:that|their|the|it|this)\\b|\\bdiscount|\\b(?:better|lower)\\s+(?:price|rate|deal|number)\\b|come\\s+down|knock\\s+\\S+\\s+off|wiggle\\s+room|\\b(?:do|go)\\s+(?:any\\s+)?(?:better|lower)\\b|negotiab|\\bcheaper\\b(?!\\s+(?:if|when|at|for|per|by)\\b)|any\\s+room\\s+on|\\b(?:is|was)\\s+(?:that|this|it)\\s+(?:your|the)\\s+best\\b",
    // Money already charged or owed.
    "(?<!\\badd\\s+to\\s+)\\b(?:the|my|your|our|an|this|that|last)\\s+(?:invoice|receipt|refund|statement|bill)\\b(?!\\s+(?:books?|pads?|forms?))|\\binvoice\\s*(?:#|no\\.?|number)?\\s*\\d|\\b(?:refunded|overcharg\\w*|owed|past\\s+due)\\b|(?<!\\b(?:would|will|should)\\s+(?:i|we)\\s+)\\bowe\\b|\\b(?:was|were|been|got|am|are)\\s+(?:charged|billed|invoiced)\\b|\\bcharged\\s+(?:me|us|my|twice)\\b|\\bhow\\s*much\\s+(?:is|was|of|for)\\s+(?:the|my|a)\\s+(?:deposit|balance|shipping|tax|difference|bill|late)\\b",
    // Not a price.
    "\\bquote\\s+(?:from|by|of\\s+the\\s+day)\\b|\\bquote\\s+(?:(?:your|the|this|our|my)\\s+)?(?:[\\w-]+\\s+)?(?:reference|ref|number|code|id|account|order|invoice|p\\.?o\\.?)\\b|\\b(?:exchange|interest|pay|response|open|click|conversion|tax|mortgage|mileage|growth|processing|hourly\\s+pay)\\s+rates?\\b|\\b(?:salary|wages?)\\b|\\bhow\\s*much\\s+(?:time|longer|notice|space|room|lead\\s+time|weight|ink|paper)\\b|\\bestimated\\b|cost\\s+of\\s+living|\\b(?:at\\s+)?no\\s+(?:extra\\s+)?cost\\b|free\\s+of\\s+charge|\\bin\\s+charge\\b|at\\s+any\\s+rate|first[-\\s]rate",
    "\\b(?:time|timing|delivery|turnaround|lead[-\\s]?time|completion)\\s+estimates?\\b|\\b(?:press\\s+release|article|blog(?:\\s+post)?|interview|podcast|testimonial|newsletter|news\\s+story|journalist|reporter)\\b|\\bestimates?\\s+(?:for|of|on)\\s+(?:(?:the|your|an?)\\s+)?(?:[a-z]+\\s+)?(?:time|date|arrival|timeline|turnaround|eta|delivery)\\b|\\bestimates?\\s+(?:of|on|for|as\\s+to)\\s+(?:when|how\\s+long|timing)\\b|\\bguess\\s+(?:how|what)\\b|\\b(?:number|reference|ref|code|p\\.?o\\.?)\\b[^.!?]{0,20}\\b(?:in|on|with)\\s+(?:your|all|any)\\s+(?:repl|correspond|payment)",
    // Taken back.
    "\\b(?:no\\s+(?:need|longer)|don'?t\\s+(?:need|want|bother|worry)|do\\s+not\\s+(?:need|want)|not\\s+(?:looking|asking|interested|ready)|never\\s?mind|disregard|ignore\\s+(?:my|the)|cancel|changed\\s+(?:my|our)\\s+mind|went\\s+with|going\\s+with\\s+(?:another|someone|a\\s+different))\\b",
    // The reader's own shop talking, or a price somewhere else.
    "\\b(?:did|do|should|shall|would|could)\\s+we\\s+(?:charge|quote|price|bill)\\b|\\bwhat\\s+(?:did|do|should)\\s+we\\b|\\bwe\\s+(?:charged|quoted|priced|billed|usually\\s+charge)\\b|\\bwhat\\s+should\\s+i\\s+(?:quote|charge|tell)\\b|\\b(?:the|a|this|that)\\s+customer\\b",
    "\\bhow\\s*much\\s+(?:did|was|were|have|had)\\b|\\bdid\\s+(?:you|u|they|he|she|we|i)\\b|\\bwhat\\s+did\\s+(?:it|that|they|you)\\s+(?:cost|charge|pay|run)\\b|\\b(?:their|his|her)\\s+(?:[\\w-]+\\s+)?(?:quote|estimate|price|prices|rates?)\\b",
  ].join("|"),
);

/** Work a shop is asked to price. */
const EN_WORK = re(
  `\\b(?:${[
    "print(?:s|ed|ing)?|reprint|letters\\b|(?:re)?wrap(?:s|ped|ping)?(?!\\s+up)|embroider\\w*|engrav\\w*|laminat\\w*|letter(?:ing|ed|heads?)|screen\\s*print\\w*|sublimat\\w*|heat\\s+press\\w*|dtg|die[-\\s]?cut",
    "vinyl|banners?|signage|signs?\\b(?!\\s+(?:up|in|off|on)\\b)|decals?|stickers?|magnets?|posters?|graphics|logos?|labels?|canvas|murals?|backdrops?|displays?|tents?|canop(?:y|ies)|flags?|table\\s*(?:cloths?|covers?|throws?)",
    "flyers?|brochures?|postcards?|booklets?|business\\s+cards?|cards?\\b|invitations?|invites\\b|menus?\\b|door\\s+hangers?|envelopes?|tickets?|folders?|notepads?|calendars?|catalog(?:ue)?s?|programs?\\b|copies|pamphlets?|leaflets?|yard\\s+signs?",
    "(?:t-?|sweat)?shirts?\\b|tees?\\b|hoodies?|polos?\\b|jerseys?|jackets?|uniforms?|aprons?|vests?\\b|hats?\\b|caps?\\b|beanies?|apparel|merch\\b|swag\\b",
    "totes?\\b|bags?\\b|mugs?\\b|koozies?|lanyards?|patch(?:es)?\\b|name\\s*(?:tags?|plates?)|badges?|plaques?|troph(?:y|ies)|medals?|awards?|pens?\\b|bottles?|tumblers?|keychains?|buttons?\\b|pins?\\b|coasters?|stamps?\\b",
    "cater(?:ing|ed)?|cakes?\\b|cupcakes?|pies\\b|pastr(?:y|ies)|cookies|lunch(?:es)?\\b|dinner\\b|buffet|appetizers?|platters?|remodel\\w*|renovat\\w*|repairs?\\b|repaint\\w*|paint(?:ing|ed)?\\b|install(?:ation|ing|ed)?\\b|fenc(?:e|ing)|roof(?:ing)?|floor(?:ing|s)?|deck\\b|drywall|tile\\b|landscap\\w*|plumbing|wiring",
    "photo(?:s|graphy|shoot)?\\b|headshots?|shoot\\b|video\\b|website|web\\s*site|landing\\s+page|design(?:ing|ed)?\\b|bouquets?|arrangements?|centerpieces?|flowers\\b|machin(?:e|ed|ing)\\b|weld(?:ing|ed)?|fabricat\\w*|parts\\b|brackets?|cleaning|haul(?:ing)?",
  ].join("|")})`,
);

/** A counted or measured thing: "200 tickets", "a 10x10 tent", "3 ft". */
const COUNTED = re(
  "\\b\\d[\\d,]*\\s*(?:x|by)\\s*\\d|\\b\\d[\\d,.]*\\s*(?:ft|foot|feet|inch(?:es)?|in\\b|cm|mm|sq|sqft|\"|pcs?|pieces?|units?|qty|dozen|sets?|people|guests|pax)\\b|\\b(?:qty|quantity)\\b|\\b\\d[\\d,]*\\s+(?!(?:am|pm|a\\.m|p\\.m|st|nd|rd|th|days?|weeks?|hours?|hrs?|minutes?|mins?|months?|years?|yrs?|dollars?|bucks|usd|percent|o'?clock|or|and|to|of|at|on|in|is|for)\\b)[a-z][\\w-]{2,}",
);

// Korean ----------------------------------------------------------------

const KO_DOC = "견적(?:서|가)?";
const KO_MONEY =
  "(?:가격|단가|비용|금액|요금|총액|제안가|원가|[가-힣]{1,3}비(?=[가는이를은도와과랑만,\\s?]|$)|값(?=[이은을도 ?]|$))";
/** How a Korean sentence asks: a request ending, a question ending, or wanting to know. */
const KO_ASKING =
  "(?:부탁|요청|문의|의뢰|받고\\s*싶|받아\\s*보고|받을\\s*수|받아\\s*볼|받아야|내\\s*주|내\\s*줘|내\\s*봐|뽑아\\s*주|뽑아\\s*줘|해\\s*주세요|해\\s*줘|톡\\s*주|연락\\s*주|답\\s*(?:좀\\s*)?주|회신|제시|산정|산출|알고\\s*(?:진행|결정|시작)|알아야|보내\\s*주|보내줘|알려\\s*주|알려줘|알려\\s*줄|알\\s*수|알고\\s*싶|궁금|여쭤|여쭙|안내\\s*(?:부탁|해\\s*주|좀|바랍)|가능할까|가능한가|가능한지|주세요|주실|주시면|주시기|줘요|줘\\b|좀요|불러\\s*주|말씀해\\s*주|가늠|원합니다|바랍니다)";
const KO_QUESTION =
  "(?:얼마|어떻게\\s*(?:되|돼|될|하|할)|어느\\s*정도|어떤가요|인가요|인지|일까요|될까요|될지|나올까요|나오나요|나와요|드나요|들까요|드는지|들지|해요\\?|하나요|[?？]\\s*$)";

const KO_ASKS: readonly AskPattern[] = [
  ask("doc", `${KO_DOC}\\s*(?:좀\\s*)?(?:을|를|은|도|만)?[^.?!？]{0,20}?${KO_ASKING}`),
  ask("bare", `${KO_DOC}\\s*(?:좀\\s*)?(?:요|요청|문의|의뢰)?\\s*[.~!?？]*$`),
  ask("strong", `${KO_MONEY}\\s*(?:이|가|은|는|을|를|도|만|좀)?[^.?!？]{0,24}?${KO_ASKING}`),
  // A price word and its question together are the whole ask: "작업비가 얼마나 될지".
  ask("strong", `${KO_MONEY}\\s*(?:이|가|은|는|을|를|도|만|좀)?[^.?!？]{0,24}?${KO_QUESTION}`),
  // 얼마 in any form (얼마로, 얼마꼴, 얼만지, ...); what it must not be is in KO_NOT_AN_ASK.
  ask("money", "얼마|얼만|얼매|을매"),
  // The same job priced again: "5,000부 기준으로 다시 뽑아 주시겠어요?".
  ask(
    "strong",
    "(?:기준|수량|조건|사양)(?:으로|에\\s*맞춰)[^.?!]{0,10}다시\\s*(?:뽑아|내\\s*주|산정|계산|보내|받아)",
  ),
  ask(
    "money",
    "어느\\s*(?:정도|선)(?:로|을|에서)?\\s*(?:예산|생각|예상|준비|잡|들|드는|나오|하면|하는지|하나|할까)|예산[^.?!]{0,10}어느\\s*정도",
  ),
  // An item of a list of questions: "1) 개당 단가 (500 / 1,000개 구간별)".
  ask("bare", `^(?:\\d+[).]|[-*•])\\s*(?:[가-힣A-Za-z0-9]+\\s+){0,4}${KO_MONEY}[^.?!]{0,40}$`),
  ask(
    "bare",
    `^(?:[가-힣A-Za-z0-9]+\\s+){0,8}${KO_MONEY}\\s*(?:문의|요청)?\\s*(?:은요|는요|좀요|요)?\\s*[?？~.]*$`,
  ),
];

/** A request ending or a polite question: the sentence is put to the reader. */
const KO_DIRECTED = new RegExp(
  `${KO_ASKING}|나요|까요|ㄴ가요|인가요|세요|십시오|습니까|입니까|돼요|해요|에요|예요|죠`,
);

const KO_SLANG = /총알|숫자\s*(?:하나\s*)?불러|최대한\s*(?:싸게|저렴하게)|제일\s*(?:착하게|싸게)/;

const KO_NOT_AN_ASK = re(
  [
    // The sender hands a price over, or sells.
    `${KO_DOC}\\s*(?:을|를|은)?\\s*(?:보내\\s*드|송부\\s*(?:드|합니다|하오니)|드립니다|드려요|드렸|첨부|전달\\s*드|안내\\s*드|제출)`,
    `(?:첨부|송부|전달)(?:한|된|해\\s*드린|드린)\\s*${KO_DOC}|단가표\\s*(?:를)?\\s*(?:첨부|송부|보내\\s*드)|발주서`,
    "저희\\s*(?:는|가|도|회사|업체|제품|서비스)[^.?!]{0,40}(?:제공|공급|제안|드립니다|해\\s*드|절감|할인|가능합니다)|(?:절감|줄여)\\s*드|무료\\s*(?:견적|상담|체험)|건당|당일\\s*납품",
    // One that exists.
    `(?:보내\\s*주신|주신|받은|지난번|저번|드린|주셨던|말씀하신)\\s*(?:[가-힣]+\\s+){0,2}?${KO_DOC}(?!\\s*(?:과|와)?\\s*(?:별도|다르|달리|다시))`,
    `${KO_DOC}[^.?!]{0,10}(?:주셔서|해\\s*주셔서)\\s*(?:감사|고맙)|${KO_DOC}\\s*(?:감사|고맙)|${KO_DOC}\\s*(?:문의|요청)\\s*(?:게시판|페이지|양식|폼|버튼|메뉴|기능)`,
    `${KO_DOC}(?!\\s*(?:을|를)?\\s*(?:요청|의뢰|부탁|문의))[^.?!]{0,16}(?:잘\\s*받|잘\\s*봤|확인했|확인하였|검토|대로|유효|승인|확정|수락|진행하겠|진행할게|진행해\\s*주|금액에서|금액으로|금액이\\s*(?:높|초과|부담)|보다)`,
    `(?:말씀하신|안내해\\s*주신|알려\\s*주신|보내\\s*주신|받은)\\s*(?:[가-힣]+\\s+){0,2}?(?:금액|가격|단가)|(?:금액|가격|단가)[^.?!]{0,6}그대로|그대로\\s*(?:죠|인가요|인지|맞|두|진행)|(?:가격|금액|단가)[^.?!]{0,10}(?:고쳐|고치|수정|바꿔|바꾸|변경해)|얼마\\s*받(?:을까|아야|으면|죠|을지)|조정되|변경되|(?:제작|공급|제공|시공|설치|관리|대행)해\\s*드립니다|만들어\\s*드립니다|드릴까요`,
    // Haggling.
    "비싸|부담(?:스|이\\s*되)|네고|할인|깎|빼\\s*주|조정\\s*(?:가능|부탁|해|좀)|인하|맞춰\\s*주실|더\\s*(?:싸게|저렴)",
    // Notices, bills, pay.
    "인상|변경됩니다|입금\\s*(?:했|완료|확인|드렸|하였|내역|부탁|바랍)|세금계산서|계산서|영수증|환불|청구|결제\\s*(?:했|완료|확인|내역|금액|되었|됐|수단)|잔금|계약금|이용료|납부|미수|연체",
    "급여|시급|연봉|월급|일당|수당|임금|금리|이자|환율",
    `(?:가격|금액|단가|견적)(?:은|는|도)?[^.?!]{0,12}(?:안내\\s*받|알고\\s*있|들었)|${KO_DOC}\\s*(?:을|를|은|도)?\\s*(?:잘\\s*)?(?:보내\\s*주셨|받았|받아\\s*봤|주셨)`,
    // Time, or an amount that is no question about this shop's price.
    "얼마\\s*전|얼마나(?!\\s*(?:하|드|들|나오|나올|되|될|할|장전|털|깨|생각|예상|준비|잡|필요|예산))|얼마\\s*안|얼마든지|얼마\\s*(?:받았|냈|줬|들었|썼|였|이었)|얼마에\\s*(?:갔|샀|했어|주고|팔|받았)|얼마였",
    // Taken back.
    "필요\\s*없|안\\s*해도|취소|됐습니다|괜찮습니다|자체적으로|다른\\s*(?:곳|업체)(?:에서|으로|에)\\s*(?:하기로|맡기|진행)",
  ].join("|"),
);

const KO_WORK =
  /인쇄|출력|명함|전단|현수막|배너|간판|입간판|현판|안내판|명패|스티커|라벨|포스터|리플렛|브로슈어|책자|카탈로그|봉투|초대장|청첩장|메뉴판|응모권|티켓|티셔츠|반팔티|카라티|단체복|단체티|후드|조끼|유니폼|바람막이|앞치마|모자|볼캡|자수|나염|실크|판촉물|답례품|머그|텀블러|에코백|볼펜|수건|타월|달력|버튼|메달|트로피|상패|자석|천막|테이블보|백월|랩핑|시트지|아크릴|제작|시공|설치|도배|도색|인테리어|케이터링|도시락|출장\s*뷔페|촬영|영상|꽃다발|화환|화분|가공|도금|용접|홈페이지|웹사이트|로고|디자인/;
const KO_COUNTED = /\d[\d,]*\s*(?:부|장|개|벌|매|세트|박스|권|평|명|인분|대|칸|미터|m\b|cm|mm|종)/;

// The reading ---------------------------------------------------------------

const ASK_THRESHOLD = 3;
/** A named quote stands alone; a price question needs a direction or a job. */
const WEIGHT: Readonly<Record<AskKind, number>> = { doc: 3, strong: 2, money: 1, bare: 1 };
const SHORT_MAIL_WORDS = 25;
const REPLY_SUBJECT = /^\s*(?:re|fwd?|fw|답장|회신|전달)\s*[:：]/i;
const HANGUL = /[가-힣]/;
/** The sentence speaks to the reader, or of the sender as the one to be told. */
const EN_DIRECTED = /\b(?:you|your|u|ur|ya|y'?all|me|us)\b/;
const EN_PLEA =
  /\b(?:please|pls|plz|needed|wanted|request(?:ed)?|inquiry|enquiry|rfq|rough|quick|ballpark)\b/;
const BARE_DOC = /quot|estimate|rfq|\bbid\b|견적/;
/**
 * The writer is the one who sells or has already sent a price. Read over the
 * whole mail: a pitch or a follow-up on the writer's own quote often ends in a
 * question that reads like an ask ("Any questions on the total?").
 */
const SELLER = re(
  [
    `\\b(?:${DOC}|proposal|pricing|prices?|numbers)\\s+(?:i|we)\\s+(?:sent|gave|emailed|quoted|provided|put\\s+together)\\b`,
    "\\bfree\\s+(?:quote|estimate|consultation|audit|trial)\\b|no[-\\s]obligation",
    `\\b(?:send|give|get|offer|email|prepare|provide)\\s+(?:you|u)\\s+(?:a|an|our|my|some)\\s+(?:[\\w-]+\\s+)?(?:${DOC}|price|pricing|proposal)\\b`,
    "\\bour\\s+(?:[\\w-]+\\s+)?(?:prices|pricing|rates|price\\s*list)\\b|\\bwe\\s+(?:offer|speciali[sz]e)\\b|\\bsave\\s+you\\b|\\boverpay\\w*|\\byour\\s+savings\\b|\\bwe'll\\s+(?:show|help|handle|take\\s+care)\\b",
    "\\b(?:comes?|came)\\s+to\\s+[$€£]\\s*\\d|\\bis\\s+due\\s+(?:on\\s+|by\\s+)?(?:\\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))",
    "thank\\s+you\\s+for\\s+your\\s+(?:payment|order|purchase)|next\\s+billing\\s+date|\\bamount\\s*(?:due|paid)?\\s*:|\\border\\s+(?:total|summary)\\b|payment\\s+(?:received|confirmation)",
    "(?<!첨부|전달|송부|공유|회신)해\\s*드립니다|만들어\\s*드립니다|보내\\s*드릴까요|무료\\s*(?:견적|상담|체험)|저희\\s*(?:회사|업체)는|(?:지난번|저번에)?\\s*드린\\s*(?:[가-힣]+\\s+){0,2}?견적",
  ].join("|"),
);
/** Someone looking for work, not for a price. */
const JOB_SEEKER =
  /\b(?:resum[eé]|cv\b|cover\s+letter|internship|job\s+(?:post|posting|opening|ad|listing)|applying\s+for|help\s+wanted|(?:the|this|that)\s+(?:position|role|opening)|my\s+application|portfolio\s+is\s+attached)\b|채용|지원합니다|이력서|구인/i;
/** Someone writing for publication: the quote they want is a statement. */
const PRESS =
  /\b(?:writing|working\s+on)\s+(?:a|an)\s+(?:piece|article|story|feature|column)\b|\bfor\s+(?:the|our)\s+(?:local\s+)?(?:paper|newspaper|magazine|blog|podcast)\b|\b(?:journalist|reporter)\b|기사를\s*쓰|기자입니다|취재/i;
/** A stated amount: the writer gives a price, which an ask in a subject never does. */
const STATED_AMOUNT = /[$€£₩]\s*\d|\d[\d,]*\s*(?:원|만\s*원|usd|dollars)\b/i;

function askWeight(sentence: Sentence, korean: boolean): number {
  const low = sentence.low;
  if ((korean ? KO_NOT_AN_ASK : EN_NOT_AN_ASK).test(low)) return 0;
  let best = 0;
  for (const { kind, pattern } of korean ? KO_ASKS : EN_ASKS) {
    if (!pattern.test(low)) continue;
    // A bare price word asks only as a question or a plea, never as a heading
    // ("Quote for the Henderson job" may be the quote itself).
    if (
      kind === "bare" &&
      !korean &&
      !sentence.question &&
      !EN_PLEA.test(low) &&
      !/\b(?:for|on)\s+\d/.test(low)
    ) {
      continue;
    }
    // A named quote as a plea ("Rough estimate for gutter replacement") weighs more.
    const named = kind === "bare" && BARE_DOC.test(low);
    best = Math.max(best, WEIGHT[kind] + (named ? 1 : 0));
  }
  if (!best) return (korean ? KO_SLANG : EN_SLANG).test(low) ? 1 : 0;
  // Korean drops "you"; its request endings (…주세요, 부탁…) carry the direction.
  const directed = korean ? KO_DIRECTED.test(low) : EN_DIRECTED.test(low);
  return best + (directed ? 1 : 0);
}

/**
 * The sentence of this mail that asks the reader for a price, or null. `text`
 * is what the main reader reads (body, else snippet, else subject).
 */
export function wideQuoteRequest(subject: string, text: string): string | null {
  if (MASS_MAIL.test(text) || JOB_SEEKER.test(text) || JOB_SEEKER.test(subject)) return null;
  if (PRESS.test(text)) return null;
  const sentences = sentencesOf(text);
  if (!sentences.length) return null;
  const own = sentences.map(({ low }) => low).join(" ");
  if (SELLER.test(own)) return null;
  const korean = HANGUL.test(own) || (HANGUL.test(subject) && !/[a-z]{4}/i.test(own));
  const work = korean ? KO_WORK : EN_WORK;
  const counted = korean ? KO_COUNTED : COUNTED;
  const subjectLow = subject.toLowerCase().replace(/[’‘`]/g, "'").trim();
  const words = own.split(/\s+/).filter(Boolean).length;

  // What ties an ask to a job, beyond its own wording.
  const named = work.test(own) || work.test(subjectLow);
  const job =
    (named ? 2 : 0) +
    (counted.test(own) || counted.test(subjectLow) ? 1 : 0) +
    (words <= SHORT_MAIL_WORDS ? 1 : 0);

  for (const sentence of sentences) {
    const weight = askWeight(sentence, korean);
    if (weight && weight + job >= ASK_THRESHOLD) return sentence.text.slice(0, 240);
  }

  // The ask in the subject, the job in the body ("RFQ: 500 flyers" over a
  // list of specs). Never on a reply, whose subject is an earlier mail's, and
  // never when the body speaks of a price another way or states one.
  if (REPLY_SUBJECT.test(subject) || !subjectLow || STATED_AMOUNT.test(own)) return null;
  const notAnAsk = korean ? KO_NOT_AN_ASK : EN_NOT_AN_ASK;
  if (sentences.some(({ low }) => notAnAsk.test(low))) return null;
  const heading: Sentence = {
    text: subject.trim(),
    low: subjectLow,
    question: /[?？]\s*$/.test(subject),
  };
  const weight = subjectAskWeight(heading, korean);
  if (weight && named && weight + job >= ASK_THRESHOLD) return heading.text.slice(0, 240);
  return null;
}

/** A subject is a heading: "Quote request", "Pricing for hoodies", "단가 문의". */
const EN_SUBJECT_ASK =
  /\b(?:quote|quotation|estimate|pricing|price|cost|rfq|bid)\s+(?:request|requested|inquiry|enquiry|needed|wanted|please|check|question)\b|\b(?:request(?:ing)?|need(?:ed|ing)?|looking)\s+(?:for\s+)?(?:a\s+|an\s+)?(?:quote|quotation|estimate|pricing|price|rfq)\b|\brfq\b|\b(?:quote|estimate|pricing|price|cost)\s*\?\s*$/i;
const KO_SUBJECT_ASK = new RegExp(
  `(?:${KO_DOC}|${KO_MONEY}|단가표)\\s*(?:문의|요청|의뢰|부탁|좀|요)|얼마`,
);

function subjectAskWeight(heading: Sentence, korean: boolean): number {
  const direct = askWeight(heading, korean);
  if (direct) return direct;
  if ((korean ? KO_NOT_AN_ASK : EN_NOT_AN_ASK).test(heading.low)) return 0;
  return (korean ? KO_SUBJECT_ASK : EN_SUBJECT_ASK).test(heading.low) ? 1 : 0;
}

/**
 * What a customer mail asks for, as classifyCustomerRequest reads it, and for
 * a user the flag is open to, an undated quote request where the main reader
 * finds nothing and the wider one finds an ask. The main reader always
 * decides first: what it reads is never changed here.
 */
export function readCustomerRequest(
  row: { subject: string; body: string | null; snippet: string | null },
  receivedAt: Date,
  timeZone: string,
  quoteOnly: boolean,
  userId?: string,
): CustomerRequest | null {
  const text = row.body || row.snippet || row.subject;
  const request = classifyCustomerRequest(text, receivedAt, timeZone, quoteOnly);
  if (request || !quoteRequestWideOpenTo(userId)) return request;
  const reason = wideQuoteRequest(row.subject, text);
  return reason === null ? null : { kind: "undated", reason };
}
