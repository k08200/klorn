/**
 * Scores coupons and higher bills with the real model on one of the made-up sets
 * (eval/coupon-blind-N.json, eval/bill-blind-N.json), as production would decide: the
 * rules, then the model's answer checked against the mail (mail/value-ask.ts).
 *
 *   npx tsx scripts/score-value-ask.ts 2                     # the price only: no call, no key
 *   ANTHROPIC_API_KEY=… npx tsx scripts/score-value-ask.ts 2 --run --save=answers.json
 *   npx tsx scripts/score-value-ask.ts 2 --from=answers.json # score saved answers again, free
 *
 * Sets kept elsewhere, unseen by who wrote the rules, instead of the number:
 *   … score-value-ask.ts --coupons=/path/coupons.json --bills=/path/bills.json
 *
 * --run costs money: it stops before the call that would pass --cap-usd, which is by
 * default the high end of the printed price. Bars: coupons at least 35 of 50 found and
 * at most 2 of 150 wrong; bills at least 20 of 30 and at most 1 of 60 wrong.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { compareBill, type DatedBill, isBillSubject, readBill } from "../src/mail/bill-facts.js";
import { type CouponFacts, readCoupon } from "../src/mail/coupon-facts.js";
import { extractEmailAddress } from "../src/mail/email-address.js";
import type { Complete } from "../src/mail/quote-request-model-read.js";
import {
  askValue,
  maskMail,
  mergeCoupon,
  parseValueAnswer,
  VALUE_ASK_MAX_TOKENS,
  type ValueAnswer,
  valueAskModel,
  valueAskPrompt,
  valueHints,
} from "../src/mail/value-ask.js";

interface Mail {
  id: string;
  from: string;
  subject: string;
  body: string;
  labels?: string[];
  listUnsubscribe?: boolean;
  receivedAt: string;
}
interface CouponItem extends Mail {
  lang: string;
  kind: string;
  gives: boolean;
  code: string | null;
  expires: string | null;
}
interface BillItem {
  id: string;
  lang: string;
  kind: string;
  higher: boolean;
  previous: number[];
  last: number;
  mails: Mail[];
}

const args = process.argv.slice(2);
const SET = args.find((arg) => /^\d+$/.test(arg)) ?? "1";
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const files = { coupon: option("coupons"), bill: option("bills") };
if (!files.coupon !== !files.bill) throw new Error("give both --coupons= and --bills=, or neither");
const load = <T>(kind: "coupon" | "bill"): T[] => {
  const path = files[kind] ?? new URL(`../eval/${kind}-blind-${SET}.json`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8")).items;
};
const coupons = load<CouponItem>("coupon");
const bills = load<BillItem>("bill").map((group) => ({
  ...group,
  mails: group.mails.map((mail, i) => ({ ...mail, id: `${group.id}#${i}` })),
}));
const all: Mail[] = [...coupons, ...bills.flatMap(({ mails }) => mails)];
/** The reader's own day: the sets write the time with the reader's offset. */
const dayOf = (mail: Mail) => mail.receivedAt.slice(0, 10);
const hintsOf = (mail: Mail) => valueHints({ ...mail, labels: mail.labels ?? [] });
const asked = all.filter((mail) => hintsOf(mail).gift || hintsOf(mail).bill);

// ── The price ───────────────────────────────────────────────────────────

const { estimateModelCostUsd } = await import("../src/llm/model-fallback.js");
const model = valueAskModel();
/** Tokens of a text at so many characters a token, Chinese and Korean apart. */
function tokensOf(text: string, latin: number, cjk: number): number {
  const dense = text.match(/[\p{Script=Han}\p{Script=Hangul}]/gu)?.length ?? 0;
  return (text.length - dense) / latin + dense * cjk;
}
const promptOf = (mail: Mail) => {
  const { system, user } = valueAskPrompt(maskMail(mail), dayOf(mail));
  return system + user;
};
/** `tool`: what the provider adds for an answer in JSON. */
const priceUsd = (mail: Mail, latin: number, cjk: number, tool: number, out: number) =>
  estimateModelCostUsd(model, tokensOf(promptOf(mail), latin, cjk) + tool, out);
// A model that cannot be made to answer at once thinks first, on top of the answer's limit.
const { acceptsForcedToolChoice, THINKING_HEADROOM_TOKENS } = await import(
  "../src/providers/anthropic-native.js"
);
const thinking = acceptsForcedToolChoice(model) ? 0 : THINKING_HEADROOM_TOKENS;
const highOf = (mail: Mail) => priceUsd(mail, 2.5, 1.8, 1_000, VALUE_ASK_MAX_TOKENS + thinking);
/** After so many answers the whole price is worked out anew; past the limit, it stops there. */
const TRIAL = 40;
const likely = asked.reduce((sum, mail) => sum + priceUsd(mail, 3.6, 1.1, 600, 80), 0);
const high = asked.reduce((sum, mail) => sum + highOf(mail), 0);
console.log(
  `${files.coupon ? "set from files" : `set ${SET}`}: ${all.length} mails, ${asked.length} asked about; ${model}: about $${likely.toFixed(3)}, at most $${high.toFixed(3)}`,
);

// ── The answers ─────────────────────────────────────────────────────────

const raw: Record<string, string> = {};
const from = option("from");
if (from) Object.assign(raw, JSON.parse(readFileSync(from, "utf8")));
else if (args.includes("--run")) {
  const { getProvider } = await import("../src/providers/index.js");
  const provider = getProvider("anthropic");
  if (!provider) {
    console.error("no provider key: nothing was run");
    process.exit(1);
  }
  const cap = Number(option("cap-usd") ?? high);
  if (!(cap > 0)) throw new Error("bad --cap-usd");
  let spent = 0;
  /** The high price of the calls under way: they count against the limit before they are paid. */
  let underWay = 0;
  let failed = 0;
  let answered = 0;
  let tooDear = false;
  const line = [...asked];
  const worker = async () => {
    for (let mail = line.shift(); mail; mail = line.shift()) {
      const most = highOf(mail);
      if (answered === TRIAL && (spent / answered) * asked.length > cap) tooDear = true;
      if (tooDear || spent + underWay + most > cap * 1.000001) {
        line.unshift(mail);
        return;
      }
      underWay += most;
      const { id } = mail;
      const complete = (async (params: object) => {
        const response = (await provider.call(params as never, model)) as unknown as {
          choices: { message?: { content?: string | null } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
        };
        const { prompt_tokens = 0, completion_tokens = 0 } = response.usage ?? {};
        spent += estimateModelCostUsd(model, prompt_tokens, completion_tokens);
        raw[id] = response.choices[0]?.message?.content ?? "";
        return response;
      }) as Complete;
      try {
        await askValue(maskMail(mail), dayOf(mail), { complete });
      } catch (err) {
        failed += 1;
        console.error(`  call failed (${err instanceof Error ? err.name : "Error"})`);
      } finally {
        underWay -= most;
        answered += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: thinking ? 4 : 8 }, worker));
  const save = option("save");
  if (save) writeFileSync(save, JSON.stringify(raw));
  console.log(`spent $${spent.toFixed(4)}; ${failed} failed, ${line.length} not asked`);
} else {
  console.log("nothing was asked; --run asks and costs money");
  process.exit(0);
}
const answerOf = (mail: Mail): ValueAnswer =>
  mail.id in raw
    ? parseValueAnswer(raw[mail.id], maskMail(mail), dayOf(mail))
    : { gift: undefined, bill: undefined };

// ── The score ───────────────────────────────────────────────────────────

const notes: string[] = [];
type Tally = Record<string, number>;
const byLang = (tallies: Record<string, Tally>, lang: string): Tally => {
  tallies[lang] ??= {};
  return tallies[lang];
};
const add = (tally: Tally, name: string, yes = true) => {
  tally[name] = (tally[name] ?? 0) + (yes ? 1 : 0);
};

function couponOf(mail: CouponItem): CouponFacts | null {
  const rules = readCoupon({
    subject: mail.subject,
    body: mail.body,
    labels: mail.labels ?? [],
    list: mail.listUnsubscribe === true,
    receivedDay: dayOf(mail),
  });
  const { gift } = hintsOf(mail).gift ? answerOf(mail) : { gift: undefined };
  if (gift === undefined) return rules;
  return gift && mergeCoupon(rules, gift, null);
}
const couponTally: Record<string, Tally> = {};
for (const mail of coupons) {
  const tally = byLang(couponTally, mail.lang);
  const facts = couponOf(mail);
  if (!mail.gives) {
    add(tally, "others");
    add(tally, "wrong", facts !== null);
    if (facts) notes.push(`WRONG ${mail.id} [${mail.kind}]`);
    continue;
  }
  add(tally, "gives");
  add(tally, "found", facts !== null);
  if (!facts) {
    notes.push(`MISSED ${mail.id} [${mail.kind}]`);
    continue;
  }
  add(tally, "whole", facts.code === mail.code && facts.lastDay === mail.expires);
  add(tally, "code", facts.code === mail.code);
  add(tally, "lastDay", facts.lastDay === mail.expires);
  // A missing day sends no reminder; a wrong one misleads.
  add(tally, "wrongDay", facts.lastDay !== null && facts.lastDay !== mail.expires);
  add(tally, "wrongCode", facts.code !== null && facts.code !== mail.code);
}

function linesOf(group: (typeof bills)[number]) {
  const unread: Date[] = [];
  const read = group.mails.flatMap((mail): (DatedBill & { address: string | null })[] => {
    const { bill } = hintsOf(mail).bill ? answerOf(mail) : { bill: undefined };
    if (bill === null) return [];
    const receivedAt = new Date(mail.receivedAt);
    const facts = readBill(mail, bill ? { ...bill, recurring: true } : null);
    if (!facts && (bill || isBillSubject(mail.subject))) unread.push(receivedAt);
    return facts ? [{ ...facts, receivedAt, address: extractEmailAddress(mail.from) }] : [];
  });
  return read.flatMap((bill) => {
    const others = read.filter(({ address }) => address === bill.address);
    const line = compareBill(bill, others, unread);
    return line ? [{ ...line, at: bill.receivedAt }] : [];
  });
}
const billTally: Record<string, Tally> = {};
for (const group of bills) {
  const tally = byLang(billTally, group.lang);
  const lines = linesOf(group);
  if (!group.higher) {
    add(tally, "others");
    add(tally, "wrong", lines.length > 0);
    if (lines.length > 0) notes.push(`BILL WRONG ${group.id} [${group.kind}]`);
    continue;
  }
  const lastAt = new Date(group.mails.at(-1)?.receivedAt ?? 0).getTime();
  const line = lines.find(({ at }) => at.getTime() === lastAt);
  const before = [...group.previous].reverse();
  const exact =
    line?.amount === group.last && line.earlier.every(({ amount }, i) => amount === before[i]);
  add(tally, "higher");
  add(tally, "found", line !== undefined);
  add(tally, "exact", exact);
  if (!line) notes.push(`BILL MISSED ${group.id} [${group.kind}]`);
  else if (!exact) notes.push(`BILL NUMBERS ${group.id}`);
  if (lines.length > (line ? 1 : 0)) notes.push(`BILL EARLY LINE ${group.id}`);
}
console.log("COUPON", JSON.stringify(couponTally));
console.log("BILL", JSON.stringify(billTally));
console.log(notes.join("\n"));
if (args.includes("--answers")) {
  // Made-up mail only: what the model said where there was something to find or it was wrong.
  const wrong = new Set(notes.map((note) => note.match(/WRONG (\S+)/)?.[1]));
  for (const mail of coupons) {
    if (!mail.gives && !wrong.has(mail.id)) continue;
    const facts = couponOf(mail);
    console.log(
      `ANSWER ${mail.id} want ${mail.code}/${mail.expires} got ${facts ? `${facts.code}/${facts.lastDay}` : "none"} :: ${raw[mail.id] ?? "(not asked)"}`,
    );
  }
  for (const group of bills) {
    if (!group.higher && !wrong.has(group.id)) continue;
    for (const mail of group.mails) {
      console.log(`ANSWER ${mail.id} :: ${raw[mail.id] ?? "(not asked)"}`);
    }
  }
}
