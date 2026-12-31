/**
 * Amounts of money as a mail writes them, for the coupon and bill rules. Only an
 * amount with its currency beside it counts; a bare number never does.
 */

export interface Money {
  amount: number;
  /** ISO 4217. "$" alone reads as USD and "¥" as JPY unless the mail is Chinese. */
  currency: string;
}

export interface FoundMoney extends Money {
  /** Where it stands in the text. */
  start: number;
  end: number;
}

const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,9}(?:\.\d{1,2}|,\d{2})?`;
const BEFORE: Record<string, string> = {
  "₩": "KRW",
  krw: "KRW",
  us$: "USD",
  usd: "USD",
  ca$: "CAD",
  cad: "CAD",
  a$: "AUD",
  aud: "AUD",
  hk$: "HKD",
  hkd: "HKD",
  nt$: "TWD",
  twd: "TWD",
  s$: "SGD",
  sgd: "SGD",
  nz$: "NZD",
  nzd: "NZD",
  c$: "CAD",
  rm: "MYR",
  "rs.": "INR",
  rs: "INR",
  inr: "INR",
  "₹": "INR",
  chf: "CHF",
  $: "USD",
  "€": "EUR",
  eur: "EUR",
  "£": "GBP",
  gbp: "GBP",
  jpy: "JPY",
  rmb: "CNY",
  cny: "CNY",
  "¥": "JPY",
  "￥": "JPY",
};
const AFTER: Record<string, string> = {
  원: "KRW",
  krw: "KRW",
  usd: "USD",
  gbp: "GBP",
  sgd: "SGD",
  hkd: "HKD",
  twd: "TWD",
  aud: "AUD",
  cad: "CAD",
  nzd: "NZD",
  myr: "MYR",
  inr: "INR",
  chf: "CHF",
  jpy: "JPY",
  cny: "CNY",
  rmb: "CNY",
  달러: "USD",
  "€": "EUR",
  eur: "EUR",
  円: "JPY",
  元: "CNY",
  圆: "CNY",
  块: "CNY",
};
/** Longest first: "US$" before "$". */
const longest = (tokens: string[]) => [...tokens].sort((a, b) => b.length - a.length);
const quote = (token: string) => token.replace(/[$.]/g, "\\$&");
const either = (tokens: string[]) => longest(tokens).map(quote).join("|");
/** "USD" must not be the end of a word; a mark may follow one ("Total due$84": a table's cells). */
const [WORDS, MARKS] = [/^[a-z]/, /^[^a-z]/].map((of) =>
  either(Object.keys(BEFORE).filter((token) => of.test(token))),
);
/** A pattern source for one amount: a mark, the number, or the number and its mark. */
export const MONEY = String.raw`(?:(?:(?<![a-z])(?:${WORDS})|(?:${MARKS}))\s?(?:${NUMBER})(?![\d%])|(?<![\d.,])(?:${NUMBER})\s?(?:${either(Object.keys(AFTER))}))`;
const MONEY_RE = new RegExp(MONEY, "giu");
const NUMBER_RE = new RegExp(NUMBER, "u");
/** Kana or a Japanese mark: only then does "¥" stay yen in a text with Han characters. */
const JAPANESE = /[\u3040-\u30ff円]/u;
const HAN = /\p{Script=Han}/u;

function amountOf(digits: string): number {
  // "1.234,56" and "12,50": the comma is the decimal mark when two digits end it.
  const text = /,\d{2}$/.test(digits)
    ? digits.replaceAll(".", "").replace(",", ".")
    : digits.replaceAll(",", "");
  return Number(text);
}

/** One amount as MONEY matched it. */
export function readMoney(text: string, wholeMail = text): Money | null {
  const digits = NUMBER_RE.exec(text)?.[0];
  if (!digits) return null;
  const mark = text.replace(digits, "").trim().toLowerCase();
  let currency = BEFORE[mark] ?? AFTER[mark];
  if (!currency) return null;
  if ((mark === "¥" || mark === "￥") && HAN.test(wholeMail) && !JAPANESE.test(wholeMail)) {
    currency = "CNY";
  }
  const amount = amountOf(digits);
  return Number.isFinite(amount) ? { amount, currency } : null;
}

export function findMoney(text: string, wholeMail = text): FoundMoney[] {
  return [...text.matchAll(MONEY_RE)].flatMap((match) => {
    const money = readMoney(match[0], wholeMail);
    return money ? [{ ...money, start: match.index, end: match.index + match[0].length }] : [];
  });
}

const CURRENCY_RE = new RegExp(
  `(?<![a-z])(?:${WORDS})(?![a-z])|${MARKS}|${either(Object.keys(AFTER).filter((token) => !/^[a-z]/.test(token)))}`,
  "giu",
);
/** Every currency the text names, beside an amount or apart from it. */
export function currenciesIn(text: string): string[] {
  const chinese = HAN.test(text) && !JAPANESE.test(text);
  const found = [...text.matchAll(CURRENCY_RE)].flatMap(([mark]) => {
    if (chinese && (mark === "¥" || mark === "￥")) return ["CNY"];
    return BEFORE[mark.toLowerCase()] ?? AFTER[mark.toLowerCase()] ?? [];
  });
  return [...new Set(found)];
}
