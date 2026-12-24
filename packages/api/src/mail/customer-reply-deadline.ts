import { duePartsOf, findDueSpans, resolveDueText } from "../pim/commitment-due.js";
import { localDateKey, localMinuteOfDay } from "../time-zone.js";

const REPLY_REQUEST =
  /\b(?:please\s+(?:reply|respond|confirm|let (?:me|us) know|get back|send (?:me|us|(?:a|the|your) (?:quote|estimate|proposal)))|(?:can|could|would|will) you\s+(?:please\s+)?(?:reply|respond|confirm|let (?:me|us) know|get back|send (?:me|us|(?:a|the|your) (?:quote|estimate|proposal))))\b|(?:회신|답장|답변|확인|견적)[^.!?\n]{0,24}(?:부탁|주세요|주실|주시면)|알려\s*주세요/i;
const QUOTE_BOUNDARY =
  /^(?:\s*>|\s*On .+ wrote:\s*$|\s*-{2,}\s*(?:Original Message|Forwarded message|전달된 메시지)|\s*(?:From|보낸 사람)\s*:)/im;
const EN_DEADLINE = /\b(?:by|before|no later than)\s*$/i;
const NEGATED_REQUEST =
  /\b(?:no (?:need|reply)|(?:don't|do not|needn't|shouldn't) (?:need to )?(?:reply|respond))\b|(?:답변|답장|회신).{0,10}(?:불필요|필요 없)/i;
const UNPARSED_TIME = /^\s+(?:at\s+\d|\d{1,2}\s*시)/i;

// The database uses these terms to shortlist rows. The patterns below decide
// whether the recipient is being asked for a quote by the extracted deadline.
export const QUOTE_SEARCH_TERMS = [
  "quote",
  "quotation",
  "estimate",
  "견적",
  // A price question names no quote (PRICE_QUESTION below).
  "how much",
  "you charge",
  "pricing",
  "price for",
  "price on",
  "price of",
  "price out",
  "price check",
  "price list",
  "qoute",
  "the cost",
  "cost to",
  "cost per",
  "would cost",
  "it cost",
  "that cost",
  "run me",
  "set me back",
  "your rate",
  "ballpark",
] as const;

// Words that open another clause ("... if you can deliver by Friday"): the
// deadline after them belongs to that clause, not to the quote.
const CLAUSE_STOP =
  "if|unless|after|before|when|whenever|while|once|until|till|since|because|though|although|whether";
const QUOTE_LEAD =
  "(?:please\\s+|(?:can|could|would|will) you\\s+(?:please\\s+)?)(?:(?:send|provide|share|give|submit)\\s+(?:(?:me|us)\\s+)?(?:a|an|the|your)\\s+(?:quote|quotation|estimate)|quote\\s+(?:me|us))";
// An optional, bounded "for [scope]" between the quote and its deadline
// ("send us a quote for the kitchen remodel by Friday"). Scope words carry no
// clause punctuation, never chain another action (and/then/also/...) and never
// open another clause (if/after/before/...).
const QUOTE_SCOPE = `(?:\\s+(?:for|on)(?:\\s+(?!(?:and|then|also|plus|or|please|${CLAUSE_STOP})\\b)[^\\s,;:!?()]*[^\\s,;:!?().]){1,8})?`;
const REPLY_BEFORE_DEADLINE =
  /^(?:please\s+|(?:can|could|would|will) you\s+(?:please\s+)?)(?:reply|respond|get back to (?:me|us))\s+(?:by|before|no later than)\s*$/i;
const QUOTE_AFTER_DEADLINE = /^\s+with\s+(?:a|an|the|your)\s+(?:quote|quotation|estimate)\b/i;
const KOREAN_QUOTE_REQUEST =
  /^\s*견적(?:서)?(?:을|를)?\s*(?:(?:회신|답장|제출)\s*(?:부탁|해\s*주)|(?:보내|주|알려)\s*(?:주세|주실|주시면|실\s*수|세요)|부탁(?:드리|해))/;
const KOREAN_QUOTE_BEFORE_DEADLINE = /^견적(?:서)?(?:을|를|은|는)?\s*$/;

// Words that would carry a deadline (or a conditional) inside an undated
// request's scope; a scope with any of them is never read as "no date".
const DEADLINE_WORDS =
  "by|before|no|later|within|due|deadline|asap|today|tonight|tomorrow|eod|eow|cob";
// The same bounded "for [scope]" as QUOTE_SCOPE, without deadline wording.
// One bounded scope word: no clause punctuation, never chaining another action
// (and/then/also/...), opening another clause (if/after/...) or naming a time.
const UNDATED_SCOPE_WORD = `(?:\\s+(?!(?:and|then|also|plus|or|please|${CLAUSE_STOP}|${DEADLINE_WORDS})\\b)(?:\\d{1,3}(?:,\\d{3})+|[^\\s,;:!?()]*[^\\s,;:!?().]))`;
const UNDATED_QUOTE_SCOPE = `(?:\\s+(?:for|on)${UNDATED_SCOPE_WORD}{1,8})?`;
// An optional opening greeting of at most two more words, closed by a comma
// ("Hi,", "Hi team,", "Good morning Sam,").
const UNDATED_GREETING =
  "(?:(?:hi|hello|hey|dear|good\\s+(?:morning|afternoon|evening))(?:\\s+[A-Za-z'’.-]+){0,2}\\s*,\\s*)?";
const QUOTE_NOUN = "(?:quote|quotation|estimate)";
const PLEASE_OR_CAN_YOU = "(?:please\\s+|(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)";
// How a customer opens a request, up to the thing asked for. The opening decides
// whether someone is asking; the noun after it decides what for. An offer ("Would
// you like a quote", "Can we get you a quote") never matches: "like" and "you"
// are not words that may stand between the two.
const ASK_GAP = `(?:\\s+(?!(?:and|then|also|plus|or|you|like|love|want|need|not|never|no|our|that|${CLAUSE_STOP})\\b)[^\\s,;:!?()]+){0,6}?`;
// A sentence without its subject ("Need a quote for 3 decals") must go on to say
// what for or by when, and never speaks about "your" project, as an advert does.
const NO_SUBJECT = "(?=.*\\s(?:for|on|by|before|asap)\\b)(?!.*\\byour\\b)";
const I_AM =
  "(?:i(?:\\s+am|\\s+was|['’]m)|we(?:\\s+are|\\s+were|['’]re))\\s+(?:just\\s+|also\\s+)?";
const ASKING =
  "(?:looking|hoping|trying|seeking|requesting|reaching\\s+out|writing|interested|inquiring|wondering(?:\\s+(?:if|whether)\\s+(?:you|i|we)\\s+(?:can|could|would))?)";
// "Can you" asks for a quote only with a verb that hands one over: "can you
// change the quote on the shirt" is about wording, not a price.
const GIVE =
  "(?:(?:please|possibly|maybe|kindly)\\s+)?(?:be\\s+able\\s+to\\s+)?(?:send|give|get|provide|share|make|prepare|email|text|shoot|submit|advise|do|work\\s+up|put\\s+together|let\\s+(?:me|us)\\s+know|tell\\s+(?:me|us))\\b";
const ASK_OPENING = `(?:${[
  `(?:can|could|would|will)\\s+(?:you|u)(?=\\s+${GIVE})`,
  "would\\s+you\\s+mind\\s+(?:sending|giving|providing|emailing)(?:\\s+over)?",
  "(?:can|could|may)\\s+(?:i|we)",
  "any\\s+chance\\s+(?:i|we)\\s+(?:can|could)",
  `any\\s+chance\\s+you\\s+(?:can|could)(?=\\s+${GIVE})`,
  "(?:i|we)(?:\\s+would|['’]d)\\s+(?:like|love|appreciate)",
  "(?:i|we)\\s+(?:just\\s+|also\\s+)?(?:need|want)",
  `${I_AM}${ASKING}`,
  "please\\s+(?:send|give|provide|share|submit|get|make|prepare|email|advise|let\\s+(?:me|us)\\s+know)",
  "(?:send|give|email|get)\\s+(?:me|us)",
  `${NO_SUBJECT}(?:need|would\\s+(?:like|love)|${ASKING})`,
].join("|")})`;
const ASK_DETERMINER = "(?:\\s+(?:a|an|the|your|some|any|\\d+))?";
const QUOTE_ASK = `${ASK_OPENING}${ASK_GAP}${ASK_DETERMINER}\\s+(?:quotes?|quotations?|estimates?)\\b`;
// More job details after a comma ("..., one color, front only"). Same bounded
// words as the scope; "maybe" makes the ask a musing, not a request.
const DETAILS = `(?:\\s*,(?!\\s*(?:maybe|perhaps|someday|eventually)\\b)${UNDATED_SCOPE_WORD}{1,6}){0,4}`;
// "quote" as the verb, always with the thing to price: "please quote 500 door
// hangers, 4/4", "could you quote the installation", "can you quote this for me".
// "Please quote your account number in replies" asks for a reference, not a price.
const NOT_A_REFERENCE =
  "(?!.*\\b(?:number|reference|ref|code|invoice|p\\.?o\\.?|correspondence|subject|repl(?:y|ies)|payment)\\b)";
const QUOTE_VERB = `${NOT_A_REFERENCE}${PLEASE_OR_CAN_YOU}quote\\s+(?:(?:me|us)\\s+)?(?:(?:for|on)\\s+)?(?:(?:this|these|it)(?:\\s+for\\s+(?:me|us))?|(?:the|a|an|our|my|\\d[\\d,]*)${UNDATED_SCOPE_WORD}{1,8}${DETAILS})`;
const QUOTE_BEFORE_DEADLINE = new RegExp(
  `^${UNDATED_GREETING}(?:(?:${QUOTE_ASK})${QUOTE_SCOPE}|${QUOTE_VERB})\\s*,?\\s+(?:by|before|no later than)\\s*$`,
  "i",
);
// A quote request whose deadline sits in a later clause: no deadline at all,
// not even a generic reply one.
const CLAUSED_QUOTE = new RegExp(
  `^${UNDATED_GREETING}(?:${QUOTE_ASK})\\b.*?\\b(?:${CLAUSE_STOP})\\s+\\S`,
  "i",
);
const UNDATED_LEAD = [
  `(?:${QUOTE_ASK})${UNDATED_QUOTE_SCOPE}`,
  QUOTE_VERB,
  `quote\\s+request\\s*(?::|for\\b)${UNDATED_SCOPE_WORD}{1,8}${DETAILS}`,
].join("|");
// A whole sentence that is only an English quote request: an optional
// greeting, the lead (with its scope), an
// optional courtesy word, then nothing but a full stop.
const UNDATED_QUOTE = new RegExp(
  `^${UNDATED_GREETING}(?:${UNDATED_LEAD})(?:\\s*,?\\s*(?:please|thanks|thank you))?[\\s.]*$`,
  "i",
);
// What may follow the thing asked for: nothing, the job, or a time this reader
// does not date ("ASAP", "today", "by end of day"). "A quote from the CEO" or
// "the quote we approved" is not a request for one.
const JOB_WORD = `(?:\\s*,)?\\s+(?!(?:then|so|later|maybe|perhaps|someday|eventually|${CLAUSE_STOP.replace("before|", "")})\\b)(?!before\\s+(?:you|i|we)\\b)(?:\\d{1,3}(?:,\\d{3})+|[^\\s,;:!?()]+)`;
const JOB = `(?:\\s*\\([^()]{0,60}\\))?(?:(?:\\s*,)?\\s+(?:for|on|by|before|asap|as\\s+soon\\s+as|today|tonight|tomorrow|please|thanks|to(?!\\s+(?:you|us|me|be)\\b))\\b(?:${JOB_WORD}){0,16})?(?:\\s+if\\s+possible)?`;
// "The cost of" is also how people talk about money in general ("the cost of
// delay"), so "of" needs one countable job after it.
const PRICE_NOUN =
  "(?:prices?|pricing|cost|rates?)(?=\\s+(?:for|on|to|by|per|asap|today|please)\\b|\\s+of\\s+(?:a|an|\\d)|[\\s.]*$)(?:\\s+(?:of|to)(?=\\s))?";
const OPEN_REQUEST = new RegExp(
  `^${UNDATED_GREETING}${ASK_OPENING}${ASK_GAP}${ASK_DETERMINER}\\s+(?:(?:quotes?|quotations?|estimates?)\\b${JOB}|${PRICE_NOUN}(?:${JOB_WORD}){0,16}(?:\\s+if\\s+possible)?)[\\s.]*$`,
  "i",
);
// "Please quote 500 door hangers by end of day": the verb, with a time not dated here.
const LOOSE_TIME_VERB = new RegExp(
  `^${UNDATED_GREETING}${QUOTE_VERB}\\s*,?\\s+(?:asap|as\\s+soon\\s+as|today|tonight|tomorrow|(?:by|before)(?!\\s+(?:you|i|we)\\b))\\b(?:${JOB_WORD}){0,8}[\\s.]*$`,
  "i",
);
const NOT_PEOPLE = "(?!\\s+(?:you|we|they|i|he|she|the|these|those|this|my|our|your)\\b)";
const PRICE_LEAD = [
  "how\\s+much\\s+for",
  "how\\s+much\\s+(?:would|will|do|does)\\s+(?:you\\s+charge|it\\s+cost)\\s+(?:for|to)",
  "how\\s+much\\s+(?:is|would|will)\\s+it\\s+(?:be\\s+)?(?:for|to)",
  `how\\s+much\\s+are${NOT_PEOPLE}`,
  "what\\s+(?:(?:would|will|do)\\s+you\\s+charge|(?:would|will|does)\\s+it\\s+cost)\\s+(?:for|to)",
  "what(?:['’]s|\\s+is|\\s+are)\\s+(?:the|your)\\s+(?:prices?|pricing|cost|rates?)\\s+(?:for|on|to|of(?=\\s+(?:a|an|\\d)))",
  "do\\s+you\\s+have\\s+(?:(?:a|any)\\s+)?(?:prices?|pricing)\\s+(?:for|on)",
  `${PLEASE_OR_CAN_YOU}price\\s+(?:out|up)`,
  `(?:${I_AM})?(?:just\\s+)?wondering\\s+(?:what|how\\s+much)\\s+it\\s+would\\s+cost\\s+(?:for|to)`,
].join("|");
// "How much would 100 stickers cost", "what would 200 brochures run me", "please
// let me know how much 25 mugs would be".
const PRICE_OF_ITEM = `(?:(?:how\\s+much|what)\\s+(?:would|will|do|does)${NOT_PEOPLE}${UNDATED_SCOPE_WORD}{1,8}\\s+(?:cost|run)(?:\\s+(?:me|us))?|(?:(?:please|(?:can|could)\\s+you)\\s+)?(?:let\\s+(?:me|us)\\s+know|tell\\s+(?:me|us))\\s+(?:how\\s+much|what)${NOT_PEOPLE}${UNDATED_SCOPE_WORD}{1,8}\\s+(?:would|will)\\s+(?:be|cost|run))`;
// A whole sentence that only asks what a job costs: "how much for 50 shirts by
// Friday", "what's the price for 24 hats". A date in it says when the job is
// needed, not when the answer is due, so the request stays undated.
const PRICE_QUESTION = new RegExp(
  `^${UNDATED_GREETING}(?:(?:${PRICE_LEAD})${UNDATED_SCOPE_WORD}{1,8}|${PRICE_OF_ITEM})${DETAILS}(?:\\s+(?:by|before)\\s+[^,;:!?()]{1,40})?(?:\\s*,?\\s*(?:please|thanks|thank you))?[\\s.]*$`,
  "i",
);
// Everyday ways to ask for a price that name no quote. A question may follow an
// introduction ("If I bring my own shirts, how much would you charge ..."), and
// the job after it may run on, but never into another clause ("... if I pay").
const JOB_TAIL = `(?:${JOB_WORD}){0,20}[\\s.]*$`;
const CASUAL_GREETING = `${UNDATED_GREETING}(?:(?:hi|hey|hello)(?:\\s+there)?\\s+)?`;
const PLEASE = "(?:please|pls|plz)";
const IT = "(?:it|this|that|something\\s+like\\s+(?:this|that))";
const YOU = "(?:you|u|y['’]?all|you\\s+guys)";
const MONEY_QUESTION = [
  `(?:how\\s+much|what)\\s+(?:would|will|do|does|might)\\s+(?:${YOU}\\s+(?:usually\\s+|normally\\s+)?charge|(?:${IT}|(?:a|an|\\d[\\d,]*)${UNDATED_SCOPE_WORD}{1,8})\\s+(?:cost(?!\\s+you\\b)|run\\s+(?:me|us)|set\\s+(?:me|us)\\s+back))\\b`,
  `what(?:['’]?s|\\s+is)\\s+${IT}\\s+(?:gonna|going\\s+to)\\s+(?:cost|run\\s+(?:me|us))\\b`,
  "how\\s+much\\s+(?:extra\\s+)?(?:to|for|is\\s+it\\s+(?:to|for)|would\\s+(?:it|that|this)\\s+be(?:\\s+(?:to|for))?)\\b",
  "how\\s+much\\s+are(?:\\s+your)?(?!\\s+(?:you|we|they|the|these|those|my|our)\\b)",
  "what(?:['’]?s|\\s+is|\\s+are)\\s+(?:the|your)\\s+(?:minimum\\s+and\\s+)?(?:prices?|pricing|cost|rates?)\\s+(?:for|on|to|of(?=\\s+(?:a|an|\\d)))\\b",
].join("|");
const CASUAL_PRICE_QUESTION = new RegExp(
  `^(?:${CASUAL_GREETING}|[^:]{1,160}(?:,|\\s(?:and|but))\\s+)(?:${MONEY_QUESTION})${JOB_TAIL}`,
  "i",
);
const CASUAL_PRICE_REQUEST = new RegExp(
  `^${CASUAL_GREETING}(?:${[
    // "Quote me 1000 flyers", "pls quote: 300 folders", "can u price 200 koozies".
    "quote\\s+(?:me|us)\\s+(?:(?:for|on)\\s+)?\\d[\\d,]*",
    `${NOT_A_REFERENCE}(?:kindly|${PLEASE})\\s+quote(?:\\s*:|(?=\\s+[^\\s,;:!?()]))`,
    `quote\\s+${PLEASE}\\s*:`,
    // A bare subject-like line: "quote for 500 stickers", "Price for 10 prints".
    "(?:quote|price|pricing)\\s+(?:for|on)\\s+\\d[\\d,]*(?!.*\\b(?:is|was|are|were|attached|below|approved|accepted|ready|sent|paid)\\b)",
    `(?:can|could|would|will)\\s+(?:you|u)\\s+(?:${PLEASE}\\s+)?(?:quote|price)\\s+(?:both|(?:that|this|it|these)(?:\\s+(?:out|up))?|\\d[\\d,]*)`,
    // "Wondering what 36 caps would cost", "let me know before noon what it'd cost to ...".
    `(?:[^:]{0,100}\\s)?(?:wondering|curious|(?:let|tell)\\s+(?:me|us)(?:\\s+know)?|like\\s+to\\s+know)(?:\\s+(?:before|by)(?:\\s+[^\\s,;:!?()]+){1,3}?)?\\s+(?:what|how\\s+much)\\s+(?:${YOU}\\s+(?:would|['’]d)\\s+charge|(?:it|that|this)(?:\\s+would|['’]d)\\s+(?:cost|run|be)|(?!(?:you|we|they|i|he|she|our|your)\\b)[^\\s,;:!?()]+${UNDATED_SCOPE_WORD}{0,8}\\s+would\\s+(?:cost|run|be))\\b`,
    "price\\s+check\\s+(?:on|for)",
    // A price under another name, or a misspelt quote.
    `${ASK_OPENING}${ASK_GAP}\\s+a\\s+(?:ballpark|qoute)`,
    "(?:do\\s+you\\s+have|(?:can|could|would)\\s+you\\s+(?:please\\s+)?send\\s+(?:me|us))\\s+(?:a|your)\\s+price\\s+list",
  ].join("|")})${JOB_TAIL}`,
  "i",
);
// A whole sentence that is only a Korean quote request ("견적 부탁드립니다",
// "주방 견적서 보내주세요"). Up to three scope words may precede 견적; none may end
// like a conditional or time clause (…면, …때, …후, …전, …까지).
const KOREAN_UNDATED_QUOTE =
  /^(?:[가-힣A-Za-z0-9]+(?<![면때후전지])\s+){0,3}견적(?:서)?(?:을|를)?\s*(?:(?:보내|회신해|제출해|공유해|알려)\s*주(?:세요|십시오|시기\s*바랍니다|시겠어요|실\s*수\s*있을까요|실\s*수\s*있나요)|(?:부탁|요청)\s*(?:드립니다|드려요|합니다|해요|드리겠습니다))[\s.~]*$/;
const UNDATED_REQUESTS = [
  PRICE_QUESTION,
  OPEN_REQUEST,
  LOOSE_TIME_VERB,
  CASUAL_PRICE_QUESTION,
  CASUAL_PRICE_REQUEST,
];
const KOREAN_DEADLINE = /까지/;
const EXPLICIT_ZONE =
  /\b(?:UTC|GMT|[ECMP][SD]?T|KST|JST|CET|CEST|BST|IST)\b|\b(?:Eastern|Central|Mountain|Pacific|Korea)\s+(?:standard\s+|daylight\s+)?time\b|[+-]\d{2}:?\d{2}\b|한국\s*(?:시간|표준시)|미국\s*(?:동부|서부)\s*시간/i;
const ZONE_JOIN = "(?:[/(]\\s*|or\\s+|[-–—]\\s*)?";
// A zone written right after the deadline (optionally as "/PT", "(EST)", "or PT", "- PT").
const ATTACHED_ZONE = new RegExp(`^\\s*${ZONE_JOIN}(?:${EXPLICIT_ZONE.source})`, "i");
// A named zone we do not know ("5pm Baghdad time"); plain "local time" is not one.
const ATTACHED_NAMED_ZONE = new RegExp(
  `^[\\s,]*${ZONE_JOIN}(?![Ll]ocal\\b)\\p{Lu}[\\p{L}.'’-]*(?:\\s+\\p{Lu}[\\p{L}.'’-]*){0,3}\\s+[Tt]ime\\b`,
  "u",
);
// Another explicit zone after a comma ("5pm PT, ET"); an ordinary comma is fine.
const COMMA_ZONE = new RegExp(`^\\s*,\\s*(?:${EXPLICIT_ZONE.source})`, "i");
// A zone code continued by a bare hyphen ("PT-BR") is not the US zone.
const HYPHENATED_ZONE = /^[-–—]\S/;
// The explicit zones read today: an uppercase generic US "ET", "CT", "MT" or
// "PT" token adjacent to the deadline, each read DST-aware in its IANA zone.
// Generic (non-quote) replies only read "ET".
const ADJACENT_US_ZONE = /^\s*([ECMP]T)\b/;
const US_TIME_ZONES: Readonly<Record<string, string | undefined>> = {
  ET: "America/New_York",
  CT: "America/Chicago",
  MT: "America/Denver",
  PT: "America/Los_Angeles",
};
const HOUR_MS = 3_600_000;
// Wording that would pair a further deadline part with the zone ("5pm ET today").
const DEADLINE_PART_GAP = /^[\s,]*(?:(?:at|on)\s+)?$/i;
// Wording that offers a second deadline as an alternative or range ("5pm PT or tomorrow",
// "5pm PT or by tomorrow", "5pm PT and tomorrow").
const ALTERNATIVE_DEADLINE_GAP =
  /^[\s,]*(?:or|and|to|through|thru|until|till|[-–—])(?:\s+(?:by|before|no\s+later\s+than))?\s*$/i;

function isQuoteDeadline(prefix: string, suffix: string) {
  if (/^\s*까지/.test(suffix)) {
    const request = suffix.replace(/^\s*까지\s*/, "");
    return (
      KOREAN_QUOTE_REQUEST.test(request) ||
      (KOREAN_QUOTE_BEFORE_DEADLINE.test(prefix) && KOREAN_QUOTE_REQUEST.test(`견적 ${request}`))
    );
  }
  return (
    QUOTE_BEFORE_DEADLINE.test(prefix) ||
    (REPLY_BEFORE_DEADLINE.test(prefix) && QUOTE_AFTER_DEADLINE.test(suffix))
  );
}

/**
 * True when the clock time written for `zone` is the one resolved and names a
 * single instant: a time inside the spring-forward gap (moved an hour) or the
 * fall-back fold (read twice) is ambiguous.
 */
function wallClockHolds(phrase: string, dueAt: Date, referenceDate: Date, zone: string) {
  const time = duePartsOf(phrase, { referenceDate, timeZone: zone }).find(
    ({ kind, value }) => kind === "time" && typeof value === "string",
  )?.value;
  if (typeof time !== "string") return true;
  const [hour, minute] = time.split(":").map(Number);
  const wall = localMinuteOfDay(dueAt, zone);
  if (wall !== hour * 60 + minute) return false;
  const day = localDateKey(dueAt, zone);
  return [-HOUR_MS, HOUR_MS].every((offset) => {
    const neighbor = new Date(+dueAt + offset);
    return localDateKey(neighbor, zone) !== day || localMinuteOfDay(neighbor, zone) !== wall;
  });
}

interface DeadlineSpan {
  reason: string;
  deadline: string;
  resolved: ReturnType<typeof resolveDueText>;
  explicitZone: boolean;
  quote: boolean;
}

export interface CustomerReplyDeadline {
  reason: string;
  deadline: string;
  dueAt: Date;
  /**
   * True when the tracked deadline is a request for a quote (the same detector
   * unlabeled quote-only mail has always used). Such a request is complete only
   * once a quote is delivered, not on the first reply.
   */
  quote: boolean;
}

/**
 * What a customer mail asks for:
 * - "dated": a request with a readable deadline (as customerReplyDeadline reads
 *   it, except that an explicit undated quote request outranks a generic one).
 * - "undated": a clear quote request whose deadline is missing, or written but
 *   not readable as a single instant. The reason is the request sentence.
 */
export type CustomerRequest =
  | { kind: "dated"; due: CustomerReplyDeadline }
  | { kind: "undated"; reason: string };

// The first span decides; every other span must agree on the same instant.
function settle(spans: readonly DeadlineSpan[], rejectExplicitZone: boolean) {
  const first = spans[0];
  if (!first || first.resolved.status !== "resolved") return null;
  const dueAt = first.resolved.dueAt;
  if (
    spans.some(
      ({ resolved, explicitZone }) =>
        (rejectExplicitZone && explicitZone) ||
        resolved.status !== "resolved" ||
        +resolved.dueAt !== +dueAt,
    )
  ) {
    return null;
  }
  return { reason: first.reason, deadline: first.deadline, dueAt };
}

/** The mail's own (unquoted) sentences, whitespace-normalized, negated requests dropped. */
function requestSentences(text: string) {
  const original = text.slice(0, 16_000).split(QUOTE_BOUNDARY, 1)[0] ?? "";
  return original
    .split(/\r?\n|[;!?。！？]+\s*|(?<!\b[ap]\.m)\.\s+(?=[A-Z가-힣])/i)
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter((reason) => reason && !NEGATED_REQUEST.test(reason));
}

function deadlineSpans(
  sentences: readonly string[],
  referenceDate: Date,
  timeZone: string,
  quoteOnly: boolean,
) {
  return sentences.flatMap((reason): DeadlineSpan[] => {
    const dueSpans = findDueSpans(reason);
    return dueSpans.flatMap(({ phrase, start, end }, index) => {
      const prefix = reason.slice(0, start);
      const rawSuffix = reason.slice(end);
      const zoneMatch = ADJACENT_US_ZONE.exec(rawSuffix);
      const zoneEnd = zoneMatch ? end + zoneMatch[0].length : end;
      const suffix = reason.slice(zoneEnd);
      if (!EN_DEADLINE.test(prefix) && !/^\s*까지/.test(suffix)) return [];
      if (UNPARSED_TIME.test(suffix)) return [];
      const quote = isQuoteDeadline(prefix, suffix);
      if (!quote && CLAUSED_QUOTE.test(prefix)) return [];
      if (quoteOnly ? !quote : !quote && !REPLY_REQUEST.test(reason)) return [];
      // Only quote requests read CT/MT/PT; a generic reply keeps reading ET alone.
      const code = zoneMatch?.[1] ?? "";
      const zone = zoneMatch && (quote || code === "ET") ? US_TIME_ZONES[code] : undefined;
      const deadline = zoneMatch ? reason.slice(start, zoneEnd) : phrase;
      const next = dueSpans[index + 1];
      const gapToNext = next === undefined ? undefined : reason.slice(zoneEnd, next.start);
      // A zone we do not read, a second zone beside the first, or a deadline
      // part or alternative deadline after the zone is never read in any zone.
      const unreadable =
        (zoneMatch !== null && zone === undefined) ||
        ATTACHED_ZONE.test(suffix) ||
        ATTACHED_NAMED_ZONE.test(suffix) ||
        (zoneMatch !== null &&
          (COMMA_ZONE.test(suffix) ||
            HYPHENATED_ZONE.test(suffix) ||
            (gapToNext !== undefined &&
              (DEADLINE_PART_GAP.test(gapToNext) || ALTERNATIVE_DEADLINE_GAP.test(gapToNext)))));
      let resolved: DeadlineSpan["resolved"] = unreadable
        ? { status: "ambiguous" }
        : resolveDueText(phrase, { referenceDate, timeZone: zone ?? timeZone });
      if (
        zone !== undefined &&
        resolved.status === "resolved" &&
        !wallClockHolds(phrase, resolved.dueAt, referenceDate, zone)
      ) {
        resolved = { status: "ambiguous" };
      }
      return [
        {
          reason: reason.slice(0, 240),
          deadline,
          resolved,
          explicitZone: EXPLICIT_ZONE.test(zoneMatch ? reason.slice(0, end) + suffix : reason),
          quote,
        },
      ];
    });
  });
}

/**
 * The first sentence that is, as a whole, an explicit quote request carrying
 * no date: a positive request lead, optional bounded scope, and no deadline
 * phrase, deadline wording or conditional clause anywhere in the sentence. A
 * price question may carry the date the job is needed (PRICE_QUESTION), and a
 * request may name a time that is not read as a date (OPEN_REQUEST).
 * The mere absence of a parsed date never makes a sentence a request.
 */
function undatedQuoteSentence(sentences: readonly string[]) {
  for (const reason of sentences) {
    if (UNDATED_REQUESTS.some((pattern) => pattern.test(reason))) {
      return reason.slice(0, 240);
    }
    const request = UNDATED_QUOTE.test(reason) || KOREAN_UNDATED_QUOTE.test(reason);
    if (!request || KOREAN_DEADLINE.test(reason) || findDueSpans(reason).length) continue;
    return reason.slice(0, 240);
  }
  return null;
}

/**
 * Classifies a customer mail. A quote request with a readable deadline is
 * "dated" with that deadline; a quote request whose deadline is missing or not
 * one instant is "undated", even when the mail also carries a dated generic
 * reply request (the quote outranks it). Only a mail without any explicit
 * quote request falls back to the generic dated reply (as
 * customerReplyDeadline reads it); anything else is null.
 */
export function classifyCustomerRequest(
  text: string,
  referenceDate: Date,
  timeZone: string,
  quoteOnly = false,
): CustomerRequest | null {
  const sentences = requestSentences(text);
  const spans = deadlineSpans(sentences, referenceDate, timeZone, quoteOnly);
  const quoteSpans = spans.filter(({ quote }) => quote);
  if (quoteSpans.length) {
    // A quote request keeps the quote's own deadline even when a labelled
    // customer also asked for a generic reply earlier in the same mail.
    const due = settle(quoteSpans, quoteOnly);
    if (due) return { kind: "dated", due: { ...due, quote: true } };
    // The quote request is explicit, only its deadline is not one instant.
    const first = quoteSpans[0];
    return first ? { kind: "undated", reason: first.reason } : null;
  }
  // An explicit quote request outranks a generic dated reply request in the
  // same mail: the quote stays open (undated) until a quote is delivered, so an
  // acknowledgement answering the generic request cannot close it.
  // customerReplyDeadline (the legacy public reader) is unchanged.
  const reason = undatedQuoteSentence(sentences);
  if (reason !== null) return { kind: "undated", reason };
  if (quoteOnly) return null;
  // Requests without a quote keep the original first-deadline priority.
  const due = settle(spans, false);
  return due ? { kind: "dated", due: { ...due, quote: false } } : null;
}

export function customerReplyDeadline(
  text: string,
  referenceDate: Date,
  timeZone: string,
  quoteOnly = false,
): CustomerReplyDeadline | null {
  const sentences = requestSentences(text);
  const spans = deadlineSpans(sentences, referenceDate, timeZone, quoteOnly);
  const quoteSpans = spans.filter(({ quote }) => quote);
  if (quoteSpans.length) {
    // A quote request keeps the quote's own deadline even when a labelled
    // customer also asked for a generic reply earlier in the same mail.
    const due = settle(quoteSpans, quoteOnly);
    return due ? { ...due, quote: true } : null;
  }
  if (quoteOnly) return null;
  // Requests without a quote keep the original first-deadline priority.
  const due = settle(spans, false);
  return due ? { ...due, quote: false } : null;
}
