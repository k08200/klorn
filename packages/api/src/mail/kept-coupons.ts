/**
 * Coupons, credits and gifts the user was given in a mail (coupon-facts.ts), kept
 * so they are not forgotten once the mail itself is settled: on Home until the
 * user is done with one or its last day has passed, and one reminder before that.
 *
 * Only for a sender proven by DMARC: a "gift" from someone posing as a shop must
 * not get a place on Home. Mail without a verdict (IMAP, Outlook) is not read. What
 * happens to a row when its mail is marked, blocked or deleted: kept-rows.ts.
 *
 * With VALUE_MODEL_READ_ENABLED it is decided once more after the model has read the
 * mail (value-ask-queue.ts): settleCoupon.
 *
 * Cost: no query for a mail that holds no coupon; a few for one that does.
 */

import type { KeptCouponKind, KeptCouponWire } from "@klorn/contract";
import type { KeptCoupon } from "@prisma/client";
import { couponKeepOpenTo, couponKeepReach } from "../config.js";
import { prisma } from "../db.js";
import { getUserNotificationLanguage } from "../notify/notification-strings.js";
import { sendPushNotification } from "../notify/push.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { ShippedLanguage } from "../shipped-languages.js";
import { addDaysToDateKey, localDateKey, localDateTimeToUtc } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import { type CouponFacts, isShopMail, readCoupon } from "./coupon-facts.js";
import { displayNameOf, extractEmailAddress } from "./email-address.js";
import { showable } from "./kept-rows.js";
import { ownedDomain } from "./mail-caution.js";
import { type MailMarkup, readMarkup } from "./mail-markup.js";
import { isPublicMailboxDomain } from "./public-mailbox-domains.js";
import { senderBlockFor } from "./sender-block-enforce.js";
import { isSuspectedFraud } from "./suspected-fraud.js";
import { mergeCoupon } from "./value-ask.js";

const DAY_MS = 86_400_000;
/** Coupons a user can have to use; the next is not kept. Also bounds every read. */
export const MAX_OPEN_COUPONS = 50;
/** A coupon without a last day from older mail (a first sync) is not news. */
const UNDATED_MAIL_DAYS = 14;
const REMIND_AT = "10:00";
export const COUPON_SWEEP_INTERVAL_MS = 10 * 60_000;
const REMINDERS_PER_SWEEP = 100;

export interface ArrivedCouponMail {
  from: string;
  subject: string;
  body: string | null;
  labels: readonly string[];
  /** The linked account it arrived in; null for the primary one. */
  accountId: string | null;
  receivedAt: Date;
  hasListUnsubscribe?: boolean;
  /** The receiving server's DMARC verdict for the From domain. */
  dmarcPass: boolean;
  /** As it arrived: the shop's own markup may name the code and the last day. */
  html?: string | null;
}

/**
 * Mid-morning, three days before the last day when that leaves time, else the day
 * before, else that day; null when none of these is still ahead.
 */
export function couponRemindAt(lastDay: string | null, timeZone: string, now: Date): Date | null {
  if (lastDay === null) return null;
  for (const daysBefore of [3, 1, 0]) {
    const at = localDateTimeToUtc(addDaysToDateKey(lastDay, -daysBefore), REMIND_AT, timeZone);
    // Not within the day it arrived: the mail itself has just said it.
    if (at.getTime() - now.getTime() >= DAY_MS / 2) return at;
  }
  return null;
}

/** Not done with, and its last day has not passed. */
const usable = (userId: string, today: string) => ({
  userId,
  closedAt: null,
  OR: [{ lastDay: null }, { lastDay: { gte: today } }],
});

const same = (a: KeptCoupon, facts: CouponFacts): boolean =>
  facts.code !== null || a.code !== null
    ? a.code === facts.code
    : a.percent === facts.percent &&
      (a.amount === null ? null : Number(a.amount)) === (facts.value?.amount ?? null) &&
      a.lastDay === facts.lastDay;

const factsOf = (facts: CouponFacts) => ({
  kind: facts.kind,
  percent: facts.percent,
  amount: facts.value?.amount ?? null,
  currency: facts.value?.currency ?? null,
  code: facts.code,
  lastDay: facts.lastDay,
});

const mayKeep = (userId: string, mail: ArrivedCouponMail): boolean =>
  mail.dmarcPass && !mail.labels.includes("SENT") && couponKeepOpenTo(userId);

function readRules(mail: ArrivedCouponMail, offer: MailMarkup["offer"], timeZone: string) {
  return readCoupon(
    {
      subject: mail.subject,
      body: mail.body,
      labels: mail.labels,
      list: mail.hasListUnsubscribe === true,
      receivedDay: localDateKey(mail.receivedAt, timeZone),
    },
    offer,
  );
}

/**
 * The user is done with this very coupon, and the shop writes about it again. The code
 * tells, or for one without a code its worth and last day. A code whose last day has
 * passed since is given anew: next year's birthday.
 */
async function isDone(
  userId: string,
  emailId: string,
  address: string,
  facts: CouponFacts,
  today: string,
): Promise<boolean> {
  if (facts.code === null && facts.lastDay === null) return false;
  const rows = await prisma.keptCoupon.findMany({
    where: {
      userId,
      emailId: { not: emailId },
      closedAt: { not: null },
      code: facts.code,
      ...(facts.code === null
        ? { lastDay: facts.lastDay }
        : { OR: [{ lastDay: null }, { lastDay: { gte: today } }] }),
    },
    orderBy: { createdAt: "desc" },
    take: MAX_OPEN_COUPONS,
  });
  return rows.some((row) => sameShop(row.address, address) && same(row, facts));
}

async function keep(
  userId: string,
  emailId: string,
  mail: ArrivedCouponMail,
  facts: CouponFacts | null,
  timeZone: string,
  now: Date,
  /** The model has read it: what the rules kept of this mail is corrected. */
  settled = false,
): Promise<boolean> {
  if (!facts) return false;
  const today = localDateKey(now, timeZone);
  if (facts.lastDay !== null && facts.lastDay < today) return false;
  const old = now.getTime() - mail.receivedAt.getTime() > UNDATED_MAIL_DAYS * DAY_MS;
  if (facts.lastDay === null && old) return false;
  const address = extractEmailAddress(mail.from);
  if (!address || (await senderBlockFor(userId, address, mail.accountId))) return false;
  if (await isSuspectedFraud(userId, { ...mail, id: emailId })) return false;

  const open = await prisma.keptCoupon.findMany({
    where: usable(userId, today),
    take: MAX_OPEN_COUPONS,
  });
  const others = open.filter((row) => row.emailId !== emailId);
  if (!settled && others.length < open.length) return false;
  // A shop's reminder about the coupon it already sent is the same coupon.
  if (others.some((row) => sameShop(row.address, address) && same(row, facts))) return false;
  if (await isDone(userId, emailId, address, facts, today)) return false;
  if (others.length >= MAX_OPEN_COUPONS) return false;
  const read = { ...factsOf(facts), remindAt: couponRemindAt(facts.lastDay, timeZone, now) };
  await prisma.keptCoupon.upsert({
    where: { userId_emailId: { userId, emailId } },
    create: {
      userId,
      emailId,
      address,
      linkedInboxAccountId: mail.accountId,
      sender: (displayNameOf(mail.from) || address).slice(0, 200),
      ...read,
    },
    update: settled ? read : {},
  });
  return true;
}

/** Keep the coupon a new mail holds, if it holds one. Never rejects. */
export async function keepCouponFrom(
  userId: string,
  emailId: string,
  mail: ArrivedCouponMail,
  now = new Date(),
): Promise<boolean> {
  if (!mayKeep(userId, mail)) return false;
  try {
    const timeZone = await getUserTimeZone(userId);
    const facts = readRules(mail, readMarkup(mail.html).offer, timeZone);
    return await keep(userId, emailId, mail, facts, timeZone, now);
  } catch (err) {
    logDbFailure("[COUPON] keep failed", err, { ids: { userId, emailId } });
    captureDbFailure("[COUPON] keep failed", err, {
      tags: { scope: "coupon.keep" },
      extra: { userId, emailId },
    });
    return false;
  }
}

/**
 * Decide once more, now that the model has read the mail: `model` is what it found
 * there, null for "nothing given". Rejects when the database does.
 */
export async function settleCoupon(
  userId: string,
  emailId: string,
  mail: ArrivedCouponMail & { offer: MailMarkup["offer"] },
  model: CouponFacts | null,
  now = new Date(),
): Promise<boolean> {
  if (!mayKeep(userId, mail)) return false;
  if (model) {
    const timeZone = await getUserTimeZone(userId);
    const facts = mergeCoupon(readRules(mail, mail.offer, timeZone), model, mail.offer);
    if (await keep(userId, emailId, mail, facts, timeZone, now, true)) return true;
  }
  await prisma.keptCoupon.deleteMany({ where: { userId, emailId, closedAt: null } });
  return false;
}

const wire = (row: KeptCoupon & { mailHere: boolean }): KeptCouponWire => ({
  id: row.id,
  emailId: row.emailId,
  mailHere: row.mailHere,
  sender: row.sender,
  kind: row.kind as KeptCouponKind,
  percent: row.percent,
  amount: row.amount === null ? null : Number(row.amount),
  currency: row.currency,
  code: row.code,
  lastDay: row.lastDay,
});

/** The user's open coupons whose last day has not passed. */
export async function openCoupons(userId: string, now = new Date()): Promise<KeptCouponWire[]> {
  const rows = await prisma.keptCoupon.findMany({
    where: usable(userId, localDateKey(now, await getUserTimeZone(userId))),
    orderBy: { createdAt: "desc" },
    take: MAX_OPEN_COUPONS,
  });
  const last = (day: string | null) => day ?? "9999";
  return (await showable(userId, rows))
    .sort((a, b) => last(a.lastDay).localeCompare(last(b.lastDay)))
    .map(wire);
}

/** Mail many shops send through: the same domain is not the same shop. */
const PLATFORMS = new Set([
  "amazonses.com",
  "cafe24.com",
  "mailchimpapp.net",
  "paypal.com",
  "sendgrid.net",
  "shopifyemail.com",
  "squareup.com",
  "stripe.com",
]);

/** The part of an address one shop owns; null for a domain many senders share. */
function shopOf(address: string): string | null {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  const owned = ownedDomain(domain);
  return isPublicMailboxDomain(domain) || PLATFORMS.has(owned) ? null : owned;
}

function sameShop(one: string, other: string): boolean {
  const shop = shopOf(one);
  return one === other || (shop !== null && shop === shopOf(other));
}

/**
 * An open coupon without a last day, on another mail of the same shop about an
 * order or a payment: nothing reminds of it, so it is said where it can be used.
 */
export async function shopCoupon(
  userId: string,
  mail: {
    id: string;
    fromAddress: string | null;
    subject: string;
    body: string | null;
    dmarcPass: boolean | null;
  },
): Promise<KeptCouponWire | null> {
  if (!couponKeepOpenTo(userId) || mail.dmarcPass !== true || !mail.fromAddress) return null;
  if (!isShopMail(mail.subject, mail.body)) return null;
  const from = mail.fromAddress;
  const rows = await prisma.keptCoupon.findMany({
    where: { userId, closedAt: null, lastDay: null, emailId: { not: mail.id } },
    orderBy: { createdAt: "desc" },
    take: MAX_OPEN_COUPONS,
  });
  const [row] = await showable(
    userId,
    rows.filter((one) => sameShop(one.address, from)),
  );
  return row ? wire(row) : null;
}

/** false when it is not the user's, or not there. Closing twice is fine. */
export async function closeCoupon(userId: string, id: string, now = new Date()): Promise<boolean> {
  const { count } = await prisma.keptCoupon.updateMany({
    where: { id, userId },
    data: { closedAt: now },
  });
  return count > 0;
}

const COPY: Record<
  ShippedLanguage,
  { title: Record<KeptCouponKind, string>; until: (day: string) => string; off: string }
> = {
  en: {
    title: {
      coupon: "A coupon ends soon",
      credit: "A credit ends soon",
      gift: "A gift card ends soon",
    },
    until: (day) => `until ${day}`,
    off: "% off",
  },
  ko: {
    title: {
      coupon: "쿠폰 기한이 곧 끝납니다",
      credit: "적립금 기한이 곧 끝납니다",
      gift: "상품권 기한이 곧 끝납니다",
    },
    until: (day) => `${day}까지`,
    off: "% 할인",
  },
  zh: {
    title: { coupon: "优惠券即将到期", credit: "余额即将到期", gift: "礼品卡即将到期" },
    until: (day) => `有效期至 ${day}`,
    off: "% 优惠",
  },
};

export function couponReminderText(
  row: Pick<KeptCoupon, "sender" | "kind" | "percent" | "amount" | "currency" | "lastDay">,
  language: ShippedLanguage,
): { title: string; body: string } {
  const copy = COPY[language];
  const worth =
    row.percent !== null
      ? `${row.percent}${copy.off}`
      : row.amount !== null && row.currency
        ? new Intl.NumberFormat(language, {
            style: "currency",
            currency: row.currency,
            currencyDisplay: "narrowSymbol",
            minimumFractionDigits: Number.isInteger(Number(row.amount)) ? 0 : 2,
          }).format(Number(row.amount))
        : null;
  const day = new Intl.DateTimeFormat(language, {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${row.lastDay}T00:00:00Z`));
  return {
    title: copy.title[row.kind as KeptCouponKind] ?? copy.title.coupon,
    body: [row.sender, worth, copy.until(day)].filter(Boolean).join(" · "),
  };
}

/** Claim, then tell. A bell row that could not be written gives the claim back. */
async function remind(row: KeptCoupon, now: Date): Promise<boolean> {
  const { count } = await prisma.keptCoupon.updateMany({
    where: { id: row.id, remindedAt: null, closedAt: null },
    data: { remindedAt: now },
  });
  if (count === 0) return false;
  // The server slept through it: nothing left to remind of.
  const today = localDateKey(now, await getUserTimeZone(row.userId));
  if (row.lastDay === null || row.lastDay < today) return false;
  if ((await showable(row.userId, [row])).length === 0) return false;
  const text = couponReminderText(row, await getUserNotificationLanguage(row.userId));
  let bell: { id: string };
  try {
    bell = await prisma.notification.create({
      data: {
        userId: row.userId,
        type: "reminder",
        title: text.title,
        message: text.body,
        link: "/today",
      },
      select: { id: true },
    });
  } catch (err) {
    await prisma.keptCoupon.updateMany({ where: { id: row.id }, data: { remindedAt: null } });
    throw err;
  }
  await sendPushNotification(
    row.userId,
    {
      ...text,
      url: "/today",
      notificationId: bell.id,
      // The noise rule reads words like "coupon" as an advertisement; this is Klorn's own.
      policyText: { title: "Reminder", body: "" },
    },
    "system",
    { bucket: "ambient" },
  );
  return true;
}

/** Remind of every coupon whose time has come, once. Never rejects. */
export async function sweepCouponReminders(now = new Date()): Promise<number> {
  const reach = couponKeepReach();
  if (reach.kind === "none") return 0;
  let sent = 0;
  try {
    const due = await prisma.keptCoupon.findMany({
      where: {
        remindAt: { lte: now },
        remindedAt: null,
        closedAt: null,
        ...(reach.kind === "only" ? { userId: { in: reach.userIds } } : {}),
      },
      orderBy: { remindAt: "asc" },
      take: REMINDERS_PER_SWEEP,
    });
    for (const row of due) {
      try {
        if (await remind(row, now)) sent += 1;
      } catch (err) {
        logDbFailure("[COUPON] reminder failed", err, { ids: { couponId: row.id } });
        captureDbFailure("[COUPON] reminder failed", err, {
          tags: { scope: "coupon.remind" },
          extra: { couponId: row.id },
        });
      }
    }
  } catch (err) {
    logDbFailure("[COUPON] sweep failed", err);
    captureDbFailure("[COUPON] sweep failed", err, { tags: { scope: "coupon.sweep" } });
  }
  return sent;
}
