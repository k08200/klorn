// FROZEN REFERENCE, do not edit: mail/customer-reply-deadline.ts as it was on main
// at 567a464, before the wider quote-request reader and shortlist were added.
// The differential test holds the flagged-off path to it. Only the two import
// paths below differ from the original.

import { duePartsOf, findDueSpans, resolveDueText } from "../../../pim/commitment-due.js";
import { localDateKey, localMinuteOfDay } from "../../../time-zone.js";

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
// Each body term is one more text match over every mail in the window, so the
// list stays at six ("quot" stands for quote and quotation). Home shows the 25
// newest matches first, so a term that also matches receipts and newsletters
// (a bare "price" or "cost") would push real requests off the first page.
export const QUOTE_BODY_SEARCH_TERMS = [
  "quot",
  "estimate",
  "견적",
  "how much",
  "you charge",
  "price for",
] as const;
// Subject and snippet are short, so they afford more price phrases. A
// customer's short question is all in its snippet.
export const QUOTE_SHORT_SEARCH_TERMS = [
  ...QUOTE_BODY_SEARCH_TERMS,
  "price on",
  "price out",
  "pricing for",
  "pricing on",
  "it cost",
  "that cost",
  "would cost",
  "cost me",
  "run me",
  "set me back",
  "your rate for",
  "price check",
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
const PLEASE_OR_CAN_YOU =
  "(?:please\\s+|(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?(?:be\\s+able\\s+to\\s+)?)";
// The openings below say who hands the quote to whom, because the same words
// carry the opposite meaning: "I'd like to get a quote" is a customer asking,
// "I'd like to submit a quote" is someone offering, and "I need to finish the
// quote" is the user's own work. So a first-person opening only accepts verbs
// of receiving, and "can you" / "please" only verbs of handing over.
const RECEIVE = "(?:please\\s+|possibly\\s+|maybe\\s+)?(?:get|have|request|receive|see|obtain)";
const HAND_OVER =
  "(?:(?:please|possibly|maybe|kindly)\\s+)?(?:be\\s+able\\s+to\\s+)?(?:(?:send|give|provide|share|make|prepare|email|text|shoot|submit|do|work\\s+up|put\\s+together)(?:\\s+(?:me|us))?|get\\s+(?:me|us))(?:\\s+(?:over|back|with))?";
const I_AM =
  "(?:i(?:\\s+am|\\s+was|['’]m)|we(?:\\s+are|\\s+were|['’]re))\\s+(?:just\\s+|also\\s+)?";
const SEEKING = `(?:(?:looking|hoping|trying|reaching\\s+out|writing|asking)\\s+(?:for|to\\s+${RECEIVE})|seeking|requesting|(?:interested\\s+in|inquiring\\s+about|asking\\s+about)(?:\\s+(?:getting|having|receiving))?|wondering\\s+(?:if|whether)\\s+(?:(?:i|we)\\s+(?:can|could)\\s+${RECEIVE}|you\\s+(?:can|could|would)\\s+${HAND_OVER}))`;
// A sentence without its subject ("Need a quote for 3 decals") must go on to say
// what for or by when, and never speaks about "your" project, as an advert does.
const NO_SUBJECT = "(?=.*\\s(?:for|on|by|before|asap)\\b)(?!.*\\byour\\b)";
const ASK_OPENING = `(?:${[
  `(?:can|could|would|will)\\s+(?:you|u)\\s+${HAND_OVER}`,
  "would\\s+you\\s+mind\\s+(?:sending|giving|providing|emailing)(?:\\s+(?:me|us))?(?:\\s+(?:over|with))?",
  `any\\s+chance\\s+you\\s+(?:can|could)\\s+${HAND_OVER}`,
  `please\\s+${HAND_OVER}`,
  "(?:send|give|email|get)\\s+(?:me|us)",
  `(?:any\\s+chance\\s+(?:i|we)\\s+(?:can|could)|(?:can|could|may)\\s+(?:i|we))\\s+${RECEIVE}`,
  `(?:i|we)(?:\\s+would|['’]d)\\s+(?:really\\s+|also\\s+)?(?:like|love|appreciate)(?:\\s+to\\s+${RECEIVE})?`,
  `(?:i|we)\\s+(?:just\\s+|also\\s+)?(?:need|want)(?:\\s+to\\s+${RECEIVE})?`,
  `${I_AM}${SEEKING}`,
  `${NO_SUBJECT}(?:need(?:\\s+to\\s+${RECEIVE})?|would\\s+(?:like|love)(?:\\s+to\\s+${RECEIVE})?|${SEEKING})`,
].join("|")})`;
// "The quote" is often one that exists already ("can we see the quote"), so it
// only follows a verb that still asks for it to be handed over.
const ASK_DETERMINER =
  "(?:\\s+(?:a|an|some|any|\\d+)|(?<=\\b(?:get|have|receive|need|want|like|me|us|send|share|provide|give|email))\\s+(?:the|your))?(?:\\s+(?:rough|quick|formal|written|ballpark|price|new|updated|best|total|exact)){0,2}";
const QUOTE_ASK = `${ASK_OPENING}${ASK_DETERMINER}\\s+(?:quotes?|quotations?|estimates?)\\b`;
// More job details after a comma ("..., one color, front only"). Same bounded
// words as the scope; "maybe" makes the ask a musing, not a request.
const DETAILS = `(?:\\s*,(?!\\s*(?:maybe|perhaps|someday|eventually)\\b)${UNDATED_SCOPE_WORD}{1,6}){0,4}`;
// "Please quote your account number in replies" asks for a reference, not a price.
const NOT_A_REFERENCE =
  "(?!.*\\b(?:number|reference|ref|code|invoice|p\\.?o\\.?|correspondence|subject|repl(?:y|ies)|payment)\\b)";
// Words quoted from a person, or an estimate of time: not a price.
const NOT_A_PRICE =
  /\b(?:press\s+release|article|blog(?:\s+post)?|interview|podcast|testimonial|essay|poem|verse|lyrics|passage|paragraph|sentence|chapter|yearbook|speech|spokes(?:person|man|woman)|ceo|mayor)\b|\bestimates?\s+(?:for|of|on)\s+(?:(?:the|your|an?)\s+)?(?:[a-z]+\s+)?(?:time|date|arrival|timeline|turnaround|eta)\b/i;
// "quote" as the verb, always with the thing to price: "please quote 500 door
// hangers, 4/4", "could you quote the installation", "can you quote this for me".
const QUOTE_VERB = `${NOT_A_REFERENCE}${PLEASE_OR_CAN_YOU}quote\\s+(?:(?:me|us)\\s+)?(?:(?:for|on)\\s+)?(?:(?:this|these|it)(?:\\s+for\\s+(?:me|us))?|(?:the|a|an|our|my|\\d[\\d,]*)${UNDATED_SCOPE_WORD}{1,8}${DETAILS})`;
const QUOTE_BEFORE_DEADLINE = new RegExp(
  `^${UNDATED_GREETING}(?:(?:${QUOTE_LEAD}|${QUOTE_ASK})${QUOTE_SCOPE}|${QUOTE_VERB})\\s*,?\\s+(?:by|before|no later than)\\s*$`,
  "i",
);
// A quote request whose deadline sits in a later clause: no deadline at all,
// not even a generic reply one.
const CLAUSED_QUOTE = new RegExp(
  `^${UNDATED_GREETING}(?:${QUOTE_LEAD}|${QUOTE_ASK})\\b.*?\\b(?:${CLAUSE_STOP})\\s+\\S`,
  "i",
);
// A whole sentence that is only an English quote request: an optional
// greeting, the lead (with its scope), an optional courtesy word, then nothing
// but a full stop.
const UNDATED_QUOTE = new RegExp(
  `^${UNDATED_GREETING}(?:(?:${QUOTE_LEAD}|${QUOTE_ASK})${UNDATED_QUOTE_SCOPE}|${QUOTE_VERB}|quote\\s+request\\s*(?::|for\\b)${UNDATED_SCOPE_WORD}{1,8}${DETAILS})(?:\\s*,?\\s*(?:please|thanks|thank you))?[\\s.]*$`,
  "i",
);
const JOB_VERB =
  "(?:print|reprint|wrap|rewrap|letter|reletter|paint|repaint|embroider|engrave|install|replace|remove|repair|fix|redo|make|build|design|produce|do|have|get)";
// What may follow the thing asked for: nothing, the job, or a time this reader
// does not date ("ASAP", "today", "by end of day"). "A quote from the CEO",
// "the quote we approved" or "a quote to the customer" is not a request for one.
const JOB_WORD = `(?:\\s*,)?\\s+(?!(?:then|so|later|maybe|perhaps|someday|eventually|${CLAUSE_STOP.replace("before|", "")})\\b)(?!before\\s+(?:you|i|we)\\b)(?:\\d{1,3}(?:,\\d{3})+|[^\\s,;:!?()]+)`;
const JOB_TAIL = `(?:${JOB_WORD}){0,20}(?:\\s+if\\s+possible)?[\\s.]*$`;
const JOB = `(?:\\s*\\([^()]{0,60}\\))?(?:(?:\\s*,)?\\s+(?:for|on|by|before|asap|as\\s+soon\\s+as|today|tonight|tomorrow|please|thanks|to(?=\\s+${JOB_VERB}\\b))\\b(?:${JOB_WORD}){0,16})?(?:\\s+if\\s+possible)?`;
const CASUAL_GREETING = `${UNDATED_GREETING}(?:(?:hi|hey|hello)(?:\\s+there)?\\s+)?`;
const PLEASE = "(?:please|pls|plz)";
const LOOSE_TIME = `(?:asap|as\\s+soon\\s+as|today|tonight|tomorrow|(?:by|before)(?!\\s+(?:you|i|we)\\b))\\b(?:${JOB_WORD}){0,8}[\\s.]*$`;
/** Sentences that ask for a quote by name, with no date this reader can use. */
const LOOSE_QUOTE_REQUESTS = [
  `${QUOTE_ASK}${JOB}[\\s.]*$`,
  // "Please quote 500 door hangers by end of day".
  `${QUOTE_VERB}\\s*,?\\s+${LOOSE_TIME}`,
  // "Quote me 1000 flyers", "pls quote: 300 folders", "can u quote both".
  `quote\\s+(?:me|us)\\s+(?:(?:for|on)\\s+)?\\d[\\d,]*${JOB_TAIL}`,
  `${NOT_A_REFERENCE}(?:kindly|${PLEASE})\\s+quote(?:\\s*:|(?=\\s+\\d))${JOB_TAIL}`,
  `quote\\s+${PLEASE}\\s*:${JOB_TAIL}`,
  `(?:can|could|would|will)\\s+(?:you|u)\\s+(?:${PLEASE}\\s+)?quote\\s+(?:both|\\d[\\d,]*)${JOB_TAIL}`,
  `${ASK_OPENING}\\s+a\\s+(?:rough\\s+)?ballpark${JOB_TAIL}`,
].map((pattern) => new RegExp(`^${CASUAL_GREETING}(?:${pattern})`, "i"));
const PRICE = "(?:prices?|pricing|cost|rates?)";
// "The cost of" is also how people talk about money in general ("the cost of
// delay"), so "of" needs one countable job after it.
const PRICE_FOR = `${PRICE}\\s+(?:for|on|to|per|by|of(?=\\s+(?:a|an|\\d)))\\b`;
const TELL_ME =
  "(?:let\\s+(?:me|us)\\s+know|tell\\s+(?:me|us)|advise(?:\\s+(?:me|us))?(?:\\s+on)?|(?:i|we)(?:\\s+would|['’]d)\\s+like\\s+to\\s+know)";
const YOU = "(?:you|u|y['’]?all|you\\s+guys)";
const IT = "(?:it|this|that|something\\s+like\\s+(?:this|that))";
// "50 shirts", "a 6 foot banner": never "time", "size" or "date", which are what
// "let me know what ... would be good" usually asks about.
const ITEM = `(?:a|an|\\d[\\d,]*)${UNDATED_SCOPE_WORD}{1,8}`;
const COSTS = "(?:cost(?!\\s+you\\b)|run\\s+(?:me|us)|set\\s+(?:me|us)\\s+back)";
const PRICE_QUESTIONS = [
  `(?:how\\s+much|what)\\s+(?:would|will|do|does|might)\\s+(?:${YOU}\\s+(?:usually\\s+|normally\\s+)?charge|(?:${IT}|${ITEM})\\s+${COSTS})\\b`,
  `what(?:['’]?s|\\s+is)\\s+${IT}\\s+(?:gonna|going\\s+to)\\s+${COSTS}\\b`,
  "how\\s+much\\s+(?:extra\\s+)?(?:to|for|is\\s+it\\s+(?:to|for)|would\\s+(?:it|that|this)\\s+be\\s+(?:to|for))\\b",
  "how\\s+much\\s+are(?:\\s+your)?(?!\\s+(?:you|we|they|the|these|those|my|our)\\b)",
  `what(?:['’]?s|\\s+is|\\s+are)\\s+(?:the|your)\\s+(?:minimum\\s+and\\s+)?${PRICE_FOR}`,
].join("|");
/**
 * Sentences that ask what something costs without naming a quote. A date in
 * them says when the job is needed, not when the answer is due. They count only
 * beside a job (SHOP_WORK): "how much to tip a barber" is no request.
 */
const PRICE_REQUESTS = [
  // A question may follow an introduction ("If I bring my own shirts, how much ...").
  `(?:[^:]{1,160}(?:,|\\s(?:and|but))\\s+)?(?:${PRICE_QUESTIONS})`,
  `${ASK_OPENING}${ASK_DETERMINER}\\s+(?:list\\s+)?${PRICE_FOR}`,
  `(?:${PLEASE_OR_CAN_YOU})?${TELL_ME}\\s+(?:(?:a|the|your)\\s+)?${PRICE_FOR}`,
  `(?:[^:]{0,100}\\s)?(?:wondering|curious|${TELL_ME})\\s+(?:what|how\\s+much)\\s+(?:${YOU}\\s+would\\s+charge|(?:${IT}|${ITEM})(?:\\s+would|['’]d)\\s+(?:${COSTS}|(?<=how\\s+much\\s.*)be(?=[\\s.]*$|\\s+(?:for|to|by|with)\\b)))`,
  `(?:do\\s+you\\s+have|(?:can|could|would)\\s+you\\s+send\\s+(?:me|us))\\s+(?:(?:a|any|your)\\s+)?(?:price\\s+list|${PRICE_FOR})`,
  `(?:can|could|would|will)\\s+(?:you|u)\\s+(?:${PLEASE}\\s+)?price\\s+(?:out|up|\\d[\\d,]*|(?:this|that|these|it)(?:\\s+(?:out|up))?)`,
  "price\\s+check\\s+(?:on|for)",
  "(?:quote|price|pricing)\\s+(?:for|on)\\s+\\d[\\d,]*(?!.*\\b(?:is|was|are|were|attached|below|approved|accepted|ready|sent|paid)\\b)",
].map((pattern) => new RegExp(`^${CASUAL_GREETING}(?:${pattern})${JOB_TAIL}`, "i"));
/** Shop work a price is asked for. A bare number of things ("12 eggs") is not. */
const SHOP_WORK = new RegExp(
  `\\b(?:${[
    "print|reprint|(?:re)?wrap(?!\\s+up)|embroider|engrav|laminat|letter(?:ing|ed|head)|to\\s+letter\\b",
    "vinyl|banner|signage|signs?\\b(?!\\s+(?:up|in|off|on)\\b)|decal|sticker|magnet|poster|graphics|logo|label",
    "flyer|brochure|postcard|booklet|business\\s+cards?|invitations?|menus?\\b|door\\s+hangers?|envelopes?|raffle\\s+tickets?",
    "(?:t-?|sweat)?shirts?\\b|tees?\\b|hoodies?|polos?\\b|jerseys?|jackets?|uniforms?|aprons?|(?:safety\\s+)?vests?\\b|hats?\\b|caps?\\b|beanies?",
    "tote|mugs?\\b|koozies?|lanyards?|patch(?:es)?\\b|name\\s*(?:tags?|plates?)|badges?|plaques?",
  ].join("|")})`,
  "i",
);
// "What would that cost" says nothing by itself; the job is in another sentence.
const PRICE_OF_THAT = new RegExp(
  `^(?:and\\s+|so\\s+)?(?:how\\s+much|what)\\s+(?:would|will|does)\\s+${IT}\\s+(?:${COSTS}|cost\\s+(?:me|us)|be)[\\s.]*$`,
  "i",
);
// A whole sentence that is only a Korean quote request ("견적 부탁드립니다",
// "주방 견적서 보내주세요"). Up to three scope words may precede 견적; none may end
// like a conditional or time clause (…면, …때, …후, …전, …까지).
const KOREAN_UNDATED_QUOTE =
  /^(?:[가-힣A-Za-z0-9]+(?<![면때후전지])\s+){0,3}견적(?:서)?(?:을|를)?\s*(?:(?:보내|회신해|제출해|공유해|알려)\s*주(?:세요|십시오|시기\s*바랍니다|시겠어요|실\s*수\s*있을까요|실\s*수\s*있나요)|(?:부탁|요청)\s*(?:드립니다|드려요|합니다|해요|드리겠습니다))[\s.~]*$/;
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
  if (NOT_A_PRICE.test(prefix)) return false;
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
 * price question may carry the date the job is needed (PRICE_REQUESTS), and a
 * request may name a time that is not read as a date (LOOSE_QUOTE_REQUESTS).
 * The mere absence of a parsed date never makes a sentence a request.
 */
function undatedQuoteSentence(sentences: readonly string[]) {
  for (const reason of sentences) {
    if (NOT_A_PRICE.test(reason)) continue;
    if (
      LOOSE_QUOTE_REQUESTS.some((pattern) => pattern.test(reason)) ||
      (SHOP_WORK.test(reason) && PRICE_REQUESTS.some((pattern) => pattern.test(reason))) ||
      (PRICE_OF_THAT.test(reason) && sentences.some((other) => SHOP_WORK.test(other)))
    ) {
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
