/**
 * The total of a bill as the model (value-ask.ts) or the mail's own markup
 * (mail-markup.ts) names it, remembered so that next month's bill can be compared with
 * it: the model is asked once per mail, and the HTML is gone after a month.
 *
 * One AnalyticsEvent row per mail and source, under an id made from the mail's, so a
 * look-up is by primary key and a mail is never asked about twice. No amount and no mail
 * text is kept: only where in the mail the total stands and its currency, and it is
 * checked against the mail again each time it is read.
 */

import { valueAskOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { writeUnlessWiped } from "../privacy/account-write-check.js";
import { type BillMail, billText, type ToldTotal } from "./bill-facts.js";
import { confirmedTotal, namedTotal, placeOfTotal } from "./bill-total.js";
import type { Money } from "./money-text.js";
import { valueAskModel } from "./value-ask.js";

export const VALUE_ASK_EVENT = "value_ask";
export const MAIL_TOTAL_EVENT = "mail_total";
/** Past the days a bill looks back (bill-note.ts). */
export const TOLD_TOTAL_KEEP_DAYS = 220;
/** Bump when the question or billText changes: older answers are then not used. */
const VERSION = 3;

const askId = (emailId: string) => `${VALUE_ASK_EVENT}:${emailId}`;
const markupId = (emailId: string) => `${MAIL_TOTAL_EVENT}:${emailId}`;
const askVersion = () => `${VERSION}:${valueAskModel()}`;

/** What is known of one mail's total. */
export interface Told {
  /** The model was asked, whatever came of it. */
  asked: boolean;
  /** The model says it is no recurring bill. */
  noBill: boolean;
  /** `currency`: the model's, which the words at that place may lack. */
  place: { at: number; length: number; currency: string } | null;
  markupPlace: { at: number; length: number } | null;
}
export const NOTHING_TOLD: Told = { asked: false, noBill: false, place: null, markupPlace: null };

function placeIn(meta: Record<string, unknown>): Told["markupPlace"] {
  const { at, length } = meta;
  return typeof at === "number" && typeof length === "number" && length > 0 && length <= 40
    ? { at, length }
    : null;
}

function askedPlaceIn(meta: Record<string, unknown>): Told["place"] {
  const place = placeIn(meta);
  const { currency } = meta;
  return place && typeof currency === "string" && /^[A-Z]{3}$/.test(currency)
    ? { ...place, currency }
    : null;
}

export async function toldTotals(
  userId: string,
  emailIds: readonly string[],
): Promise<Map<string, Told>> {
  const model = valueAskOpenTo(userId);
  const ids = emailIds.flatMap((id) => [markupId(id), ...(model ? [askId(id)] : [])]);
  if (ids.length === 0) return new Map();
  const rows = await prisma.analyticsEvent.findMany({
    where: { id: { in: ids }, userId },
    select: { id: true, meta: true },
  });
  const known = new Map(rows.map(({ id, meta }) => [id, meta]));
  return new Map(
    emailIds.map((emailId): [string, Told] => {
      const asked = known.get(askId(emailId)) as Record<string, unknown> | null | undefined;
      const markup = known.get(markupId(emailId)) as Record<string, unknown> | null | undefined;
      const current = asked != null && asked.v === askVersion();
      return [
        emailId,
        {
          asked: asked != null,
          noBill: current && asked.bill === "none",
          place: current ? askedPlaceIn(asked) : null,
          markupPlace: markup != null && markup.v === VERSION ? placeIn(markup) : null,
        },
      ];
    }),
  );
}

/** "1,286.40" and "¥1,286.40" as "1,286.40 CNY". */
const withCurrency = (words: string, currency: string) =>
  `${words.replace(/[^\d.,]/g, "")} ${currency}`;

/**
 * The total to read a bill with, checked against its text. `refused`: the sources
 * disagree, or what was told no longer stands there; then the bill has no amount.
 */
export function toldTotal(
  mail: Pick<BillMail, "subject" | "body">,
  told: Told,
): { total: ToldTotal | null; refused: boolean } {
  if (told.noBill) return { total: null, refused: true };
  const { place, markupPlace } = told;
  if (!place && !markupPlace) return { total: null, refused: false };
  const text = billText(mail);
  const at = (one: { at: number; length: number }) => text.slice(one.at, one.at + one.length);
  const totals = [
    ...(place ? [namedTotal(text, withCurrency(at(place), place.currency))] : []),
    ...(markupPlace ? [confirmedTotal(text, at(markupPlace))] : []),
  ];
  const [first] = totals;
  if (!first) return { total: null, refused: true };
  const agree = totals.every(
    (one) => one?.amount === first.amount && one.currency === first.currency,
  );
  return agree
    ? {
        total: { amount: first.amount, currency: first.currency, recurring: place !== null },
        refused: false,
      }
    : { total: null, refused: true };
}

/** Remember what the model answered: `bill` and whether something was given, as fixed words. */
export async function keepAnswer(
  userId: string,
  mail: BillMail & { id: string },
  answer: { bill: Money | null | undefined; gift: "yes" | "no" | "unusable" },
  since: Date,
): Promise<Told | null> {
  const total = answer.bill
    ? namedTotal(billText(mail), withCurrency(String(answer.bill.amount), answer.bill.currency))
    : null;
  const place = total && { at: total.at, length: total.length, currency: total.currency };
  const bill = answer.bill === null ? "none" : place ? "total" : "unusable";
  const kept = await writeUnlessWiped(userId, since, (tx) =>
    tx.analyticsEvent.createMany({
      data: {
        id: askId(mail.id),
        userId,
        event: VALUE_ASK_EVENT,
        meta: { emailId: mail.id, gift: answer.gift, bill, ...place, v: askVersion() },
      },
      skipDuplicates: true,
    }),
  );
  return kept ? { asked: true, noBill: bill === "none", place, markupPlace: null } : null;
}

/** Remember where the total of the mail's own markup stands; false when the text lacks it. */
export async function keepMarkupTotal(
  userId: string,
  mail: BillMail & { id: string },
  total: Money,
  since: Date,
): Promise<boolean> {
  const place = placeOfTotal(billText(mail), total);
  if (!place) return false;
  return writeUnlessWiped(userId, since, (tx) =>
    tx.analyticsEvent.createMany({
      data: {
        id: markupId(mail.id),
        userId,
        event: MAIL_TOTAL_EVENT,
        meta: { emailId: mail.id, ...place, v: VERSION },
      },
      skipDuplicates: true,
    }),
  );
}
