/**
 * The amount a bill asks for. Not a list of phrases: every amount is judged by the
 * words that label it ("Total to pay", "이번 달 내실 금액", "本期应缴"), a label that
 * belongs to something else (last month, a minimum, a limit) is set aside, and the
 * best one wins. Two amounts that compete are no answer: two equally good ones, or a
 * best one with a larger amount beside it that no discount explains, because a total
 * is never smaller than its parts.
 */

import { currenciesIn, type FoundMoney, findMoney, type Money } from "./money-text.js";

/** What a label may say, and how much each part weighs. Han text is simplified first. */
const SAYS: [number, RegExp][] = [
  [2, /\b(?:grand\s+)?totals?\b|합계|총|합산|合计|总|共计|实付/iu],
  [
    2,
    /\b(?:due|payable|to\s+pay|you\s+owe|owed|collect(?:ed)?|charged?\s+(?:to|you)|we\s+charged|you\s+paid|paid|debit(?:ed)?|balance)\b|청구|납부|내실|내셔야|내야|결제|출금|고지|이체|应缴|应还|应付|应交|待缴|需缴|需付|扣款|扣缴|扣费|支付|缴费|付款/iu,
  ],
  [1, /\bamount\b|금액|금액은|액\s*$|金额|额/iu],
  [
    1,
    /\bthis\s+(?:month|bill|period|invoice)\b|\b(?:new|current|statement)\b|이번\s?달|이달|당월|금월|이번|本期|本月|本次|当期/iu,
  ],
  [
    1,
    /\b(?:bill|invoice|premium|rent|fee|contribution|payment)s?\b|요금|관리비|보험료|이용료|구독료|임대료|월세|대금|费/iu,
  ],
];
/** Another month's, a part's, a limit's, or money that comes off. */
const NOT_THIS =
  /\b(?:previous|prior|last|past|opening|received|minimum|average|sub-?\s?total|estimated?|next(?!\s+(?:business|working)\s+day)|credit(?:s|ed)?|discount(?:s|ed)?|late|overdue|arrears|unpaid|thank\w*|limit|available|remaining|saved?|savings|reward|points?|cover|excess|deductible|before\s+tax|taxable|deposit|refund\w*|per|each|rate|win|prizes?|up\s+to|from|would|(?:whole|full)\s+year|year(?:ly)?|annual(?:ly)?|so\s+far|to\s+date|after\s+the\s+due\s+date)\b|전월|지난|전년|직전|이전|최소|평균|예상|다음(?!\s?영업일)|미납|연체|할인|한도|잔액|감면|포인트|적립|공급가|단가|최대|환불|환급|보증금|1인|연간|(?<!\d)1년|누적|지금까지|그동안|납기\s?후|기한\s?(?:후|이?\s?지나)|이후|上期|上月|上个月|上次|去年|最低|平均|预计|下月|下期|优惠|折减|减免|滞纳|欠费|余额|额度|已付|已收|已缴|单价|最高|退款|积分|全年|年度|累计|至今|逾期|每/iu;
/** Said behind an amount: "$1,440 a year", "4,420,000원이 남아 있습니다". */
const NOT_THIS_AFTER =
  /^\s*(?:(?:a|per|each)\s+(?:year|annum)\b|\/\s?(?:yr|year)\b|(?:이|가)?\s?남[아은았])/iu;
const DISCOUNT = /\b(?:credit(?:s|ed)?|discount(?:s|ed)?|saved?)\b|할인|감면|优惠|折减|减免/iu;
/** Before the amount on its line, or the line above it when the amount stands alone. */
const LABEL_CHARS = 60;
/** After it: "330,000원이 결제되었습니다". */
const AFTER_CHARS = 40;
const UNIT_IN_LABEL: [RegExp, string][] = [
  [/[(（]\s?(?:원|KRW)\s?[)）]/iu, "KRW"],
  [/[(（]\s?元\s?[)）]/u, "CNY"],
];
const BARE = /^\s*[:：]?\s*(\d{1,3}(?:,\d{3})+|\d{3,9})(?:\.\d{2})?\s*$/u;
const MAX_AMOUNTS = 80;

const weigh = (label: string): number =>
  SAYS.reduce((sum, [weight, words]) => sum + (words.test(label) ? weight : 0), 0);

interface Candidate extends Money {
  /** How much its label speaks for it; 0 also when it is set aside. */
  score: number;
  /** Its label gives it to something else: last month, a limit, a discount. */
  aside: boolean;
  /** It comes off the bill. */
  off: boolean;
}

/** "Your cover is paid: we collected": what follows the colon is about the amount. */
const lastClause = (label: string) =>
  label
    .split(/[:：;；]\s*/u)
    .filter((part) => /\p{L}/u.test(part))
    .at(-1) ?? label;

function judge(line: string, above: string, money: FoundMoney, from: number): Candidate {
  const before = line.slice(Math.max(from, money.start - LABEL_CHARS), money.start);
  // "-17,250원" comes off the bill.
  // So does "Reward  –55.0": the dash touches the number and not the word.
  const minus =
    /\s[-−–]$/u.test(before) ||
    (/[-−–]\s*$/u.test(before) && !/[\p{L}):]\s*[-–]\s*$/u.test(before));
  const own = before
    .replace(/[\s|*•.,…(（-]+/gu, " ")
    .replace(/[\s:：]+$/u, "")
    .trim();
  const label = own === "" && from === 0 ? above.slice(-LABEL_CHARS) : own;
  const taken = { amount: money.amount, currency: money.currency };
  if (
    minus ||
    money.amount <= 0 ||
    NOT_THIS.test(lastClause(label)) ||
    NOT_THIS_AFTER.test(line.slice(money.end, money.end + AFTER_CHARS))
  )
    return { ...taken, score: 0, aside: true, off: minus || DISCOUNT.test(label) };
  let score = weigh(label);
  if (score < 2) {
    const after = (
      line.slice(money.end, money.end + AFTER_CHARS).split(/[.。!?]\s|\d/u)[0] ?? ""
    ).slice(0, AFTER_CHARS);
    if (!NOT_THIS.test(after)) score = Math.max(score, Math.min(3, weigh(`${label} ${after}`)));
  }
  return { ...taken, score, aside: false, off: false };
}

/** Every amount of the mail, judged; null when there are too many to be one bill. */
function candidatesIn(text: string): Candidate[] | null {
  const candidates: Candidate[] = [];
  let above = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (!/\d/.test(line)) {
      above = line;
      continue;
    }
    const unit = UNIT_IN_LABEL.find(([mark]) => mark.test(above))?.[1];
    const bare = unit ? BARE.exec(line) : null;
    const amounts = bare
      ? [
          {
            amount: Number(bare[1].replaceAll(",", "")),
            currency: unit ?? "",
            start: 0,
            end: line.length,
          },
        ]
      : findMoney(line, text);
    let from = 0;
    for (const money of amounts) {
      if (candidates.length >= MAX_AMOUNTS) return null;
      candidates.push(judge(line, above, money, from));
      from = money.end;
    }
    // "청구금액(원) 128,400" on one line.
    const inline = UNIT_IN_LABEL.find(([mark]) => mark.test(line));
    const rest = inline ? line.slice(line.search(inline[0])).replace(inline[0], "") : "";
    const same = inline && amounts.length === 0 ? BARE.exec(rest) : null;
    if (inline && same) {
      const money = { amount: Number(same[1].replaceAll(",", "")), currency: inline[1] };
      const aside = NOT_THIS.test(line);
      candidates.push({
        ...money,
        aside,
        off: DISCOUNT.test(line),
        score: aside ? 0 : weigh(line),
      });
    }
    above = line;
  }
  return candidates;
}

const sameMoney = (a: Money, b: Money): boolean =>
  a.amount === b.amount && a.currency === b.currency;

/**
 * A larger amount of the same money that nothing sets aside: then `total` may be only
 * a part of it. Not when what comes off the bill makes up the difference.
 */
function outdone(total: Money, candidates: readonly Candidate[], speaks = 0): boolean {
  const alike = candidates.filter((one) => one.currency === total.currency);
  const off = alike.reduce((sum, one) => sum + (one.off ? one.amount : 0), 0);
  // "Last bill 3,408.12, paid 3,408.12": set aside once, it is set aside wherever it stands.
  const aside = new Set(alike.flatMap((one) => (one.aside ? [one.amount] : [])));
  return alike.some(
    (one) =>
      !aside.has(one.amount) && one.amount - off > total.amount + 0.005 && one.score >= speaks,
  );
}

/**
 * Another amount has the better claim: its label speaks for it more than any beside
 * `standing`. Or money comes off the bill, and `standing` may be the price before it:
 * a smaller amount that the discount explains is labelled as well.
 */
function isOutspoken(standing: readonly Candidate[], candidates: readonly Candidate[]): boolean {
  const [{ amount, currency }] = standing;
  const score = Math.max(...standing.map((one) => one.score));
  const others = candidates.filter(
    (one) => !one.aside && one.currency === currency && one.amount !== amount,
  );
  const off = candidates.reduce(
    (sum, one) => sum + (one.off && one.currency === currency ? one.amount : 0),
    0,
  );
  return others.some(
    (one) =>
      one.score > score + SAME_CLAIM ||
      (off > 0 && one.amount < amount && one.amount >= amount - off - 0.005 && one.score >= score),
  );
}
/** Labels this near in weight ("plan fee" beside no label) do not decide between two amounts. */
const SAME_CLAIM = 1;

/**
 * An amount somebody else (the model) names as the total, checked against the mail:
 * it stands there with its currency, no label gives it to something else, and no other
 * amount competes with it. Null otherwise. `stated` may lack the currency when the
 * mail names one only.
 */
export function confirmedTotal(text: string, stated: string): Money | null {
  const candidates = candidatesIn(text) ?? [];
  const named = findMoney(stated, text);
  if (named.length > 1) return null;
  const digits = NUMBER.exec(stated)?.[0];
  const amount = named[0]?.amount ?? (digits ? Number(digits.replaceAll(",", "")) : 0);
  if (!(amount > 0)) return null;
  const standing = candidates.filter((one) => one.amount === amount);
  const [found] = standing;
  const total: Money | null = found
    ? { amount, currency: found.currency }
    : digits
      ? // Only where no amount has its currency beside it: else "50,000 emails" is a number too.
        candidates.length === 0
        ? bareTotal(text, digits, amount)
        : null
      : null;
  if (!total || (named[0] && named[0].currency !== total.currency)) return null;
  if (standing.some((one) => one.currency !== total.currency)) return null;
  if (found && standing.every((one) => one.aside)) return null;
  if (standing.length > 0 && isOutspoken(standing, candidates)) return null;
  // A larger amount competes only when its own words ask for it as much: a deposit, a
  // budget or a yearly sum that says nothing of the kind does not.
  const said = Math.max(0, ...standing.map((one) => one.score));
  return outdone(total, candidates, said >= 2 ? said : 0) ? null : total;
}

const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?/u;
const NUMBERS =
  /(?<![\d.,/:-])(?:\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d{1,7}\.\d{2})(?![\d%]|[.,/:-]\d|\s?(?:[KMGT]i?B|kWh|kW|m3|㎥|㎡|度)(?![a-z]))/giu;
/** "Please pay (SGD)  1,323.26": the currency stands apart, and is the only one in the mail. */
function bareTotal(text: string, digits: string, amount: number): Money | null {
  const currencies = currenciesIn(text);
  if (currencies.length !== 1) return null;
  const numbers = (text.match(NUMBERS) ?? []).slice(0, MAX_AMOUNTS);
  if (!numbers.includes(digits)) return null;
  if (numbers.some((one) => Number(one.replaceAll(",", "")) > amount)) return null;
  return { amount, currency: currencies[0] };
}

/** An amount as digits, whatever stands beside it. */
const DIGITS =
  /(?<![\d.,/:-])\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?(?![\d%]|[.,/:-]\d)|(?<![\d.,/:-])\d{1,9}(?:\.\d{1,2})?(?![\d%]|[.,/:-]\d)/gu;
/** What "total due" weighs. */
const IN_SO_MANY_WORDS = 4;
/** "$" alone may be any of the dollars. */
const DOLLARS = new Set(["USD", "SGD", "HKD", "TWD", "AUD", "CAD", "NZD"]);

export interface NamedTotal extends Money {
  /** Where in the text it stands, so that it need not be kept as a number. */
  at: number;
  length: number;
}

/**
 * The total the model names, unless the mail speaks against it. Which of a bill's
 * amounts is the total is what the model reads well (399 of 399 on made-up bills) and
 * no list of labels does, so a larger amount beside it is no objection unless the mail
 * calls that one the total due. It must stand in the mail, in the same currency, and at
 * least once where its own words do not give it to something else: last month, a
 * minimum, a limit.
 */
export function namedTotal(text: string, stated: string): NamedTotal | null {
  const digits = stated.match(DIGITS) ?? [];
  // Read with the whole mail: "¥" is yuan in a Chinese one.
  const money = findMoney(stated, text);
  const amounts = money.map((one) => one.amount);
  const all = amounts.length > 0 ? amounts : digits.map((one) => Number(one.replaceAll(",", "")));
  const [amount] = all;
  if (all.length !== 1 || !(amount > 0)) return null;
  const [said, ...others] =
    money.length > 0 ? money.map((one) => one.currency) : currenciesIn(stated);
  if (others.length > 0) return null;

  // "Total due: $99.00" in so many words, and it names the plan's $40.00: no.
  const candidates = candidatesIn(text) ?? [];
  const own = Math.max(0, ...candidates.map((one) => (one.amount === amount ? one.score : 0)));
  const plain = candidates.some(
    (one) => one.amount > amount && one.score >= IN_SO_MANY_WORDS && one.score > own + SAME_CLAIM,
  );
  if (plain) return null;

  const places: (NamedTotal & { beside: boolean })[] = [];
  let start = 0;
  let above = "";
  for (const raw of text.split("\n")) {
    const money = findMoney(raw, text);
    const bare = [...raw.matchAll(DIGITS)].flatMap((match): FoundMoney[] => {
      const [words] = match;
      const beside = money.some((one) => one.start <= match.index && match.index < one.end);
      // "8 members", "12 bales": a small bare number is a count.
      if (beside || (!/[.,]/.test(words) && amount < 100)) return [];
      const end = match.index + words.length;
      return [{ amount: Number(words.replaceAll(",", "")), currency: "", start: match.index, end }];
    });
    for (const one of [...money, ...bare]) {
      if (one.amount !== amount) continue;
      if (places.length >= MAX_AMOUNTS) return null;
      // Judged by the words since the last amount before it on its line.
      const from = Math.max(
        0,
        ...[...money, ...bare].map(({ end }) => (end <= one.start ? end : 0)),
      );
      if (judge(raw, above, one, from).aside) continue;
      places.push({
        amount,
        currency: one.currency,
        at: start + one.start,
        length: one.end - one.start,
        beside: one.currency !== "",
      });
    }
    start += raw.length + 1;
    if (raw.trim() !== "") above = raw.trim();
  }
  const [place] = [...places.filter(({ beside }) => beside), ...places];
  if (!place) return null;
  const written = new Set(places.flatMap(({ beside, currency }) => (beside ? [currency] : [])));
  if (written.size > 1) return null;
  const { at, length } = place;
  if (written.size === 1) {
    const [currency] = written;
    const same = !said || said === currency || (said === "USD" && DOLLARS.has(currency));
    return same ? { amount, currency, at, length } : null;
  }
  // No currency beside it: the mail's only one, or the model's where the mail names none.
  const named = currenciesIn(text);
  const currency = said && (named.length === 0 || named.includes(said)) ? said : named[0];
  return currency &&
    (said || named.length === 1) &&
    (named.length === 0 || named.includes(currency))
    ? { amount, currency, at, length }
    : null;
}

/** Where in the text a confirmed total stands, so that it need not be kept as a number. */
export function placeOfTotal(text: string, total: Money): { at: number; length: number } | null {
  const places = [
    ...findMoney(text).map(({ start, end }) => ({ at: start, length: end - start })),
    ...[...text.matchAll(NUMBERS)].map((m) => ({ at: m.index, length: m[0].length })),
  ];
  // The same words get the same answer wherever they stand.
  const tried = new Set<string>();
  for (const place of places.slice(0, MAX_AMOUNTS * 2)) {
    const words = text.slice(place.at, place.at + place.length);
    if (tried.has(words)) continue;
    tried.add(words);
    const money = findMoney(words, text)[0] ?? { amount: Number(words.replaceAll(",", "")) };
    if (money.amount !== total.amount) continue;
    const found = confirmedTotal(text, words);
    if (found && sameMoney(found, total)) return place;
  }
  return null;
}

/** `text` is the mail's own words, Han simplified. */
export function billTotal(text: string): Money | null {
  const candidates = candidatesIn(text) ?? [];
  const best = Math.max(0, ...candidates.map((one) => one.score));
  if (best === 0) return null;
  const top = candidates.filter((one) => one.score === best);
  const [first] = top;
  if (!top.every((one) => sameMoney(one, first)) || outdone(first, candidates)) return null;
  return { amount: first.amount, currency: first.currency };
}
