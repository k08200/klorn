/**
 * A second look before answering (PEOPLE_HOME): deterministic facts about one
 * mail that make a payment scam likely. No model decides here, and nothing is
 * moved or blocked: the reader shows the reasons and holds back ready-made
 * answers.
 *
 * It speaks up only for an address the user has no history with, and only when
 * that mail also says a bank account changed or comes from a domain that
 * resembles one the user writes to. A first mail alone is ordinary.
 *
 * History is the exact address: the user wrote to it, or has had its mail for
 * a while. A scam address may be the start of a real one (kim@acme.co for
 * kim@acme.com), and a friendly first mail costs a scammer nothing.
 */

import type { MailCaution, MailCautionReason } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { displayNameOf, extractEmailAddress, splitAddressList } from "./email-address.js";

/** Sent mail read to learn which domains the user writes to. */
export const CAUTION_SENT_SCAN = 500;
/** Earlier mail counts as history only this long before the mail being read. */
export const CAUTION_HISTORY_DAYS = 14;
/** How long a verdict and the list behind it are kept, in process. */
const CAUTION_TTL_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
/** Mail Klorn sent on its own (auto replies, unsubscribes) is not the user knowing someone. */
const USER_SENT = [{ origin: null }, { origin: "user" }, { origin: "approved" }];
/** Body characters searched for a changed bank account. */
const BODY_SCAN_CHARS = 8_000;
/** Shorter names ("abc.com") resemble too many others. */
const MIN_BRAND_CHARS = 5;

/** Two-part public suffixes under a country code ("co.kr", "com.au"). */
const SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "go", "gov", "ne", "net", "or", "org"]);

const SHARED_MAIL_HOSTS = new Set([
  "aol.com",
  "daum.net",
  "gmail.com",
  "googlemail.com",
  "hanmail.net",
  "hotmail.com",
  "icloud.com",
  "kakao.com",
  "live.com",
  "mac.com",
  "me.com",
  "nate.com",
  "naver.com",
  "outlook.com",
  "proton.me",
  "protonmail.com",
  "yahoo.com",
]);

const PAYMENT_CHANGE = [
  /계좌(?:\s?번호)?(?:가|를|는|도)?\s{0,3}(?:변경|바뀌|바뀐|바꾸)/,
  /(?:변경된|바뀐|새로운|새)\s{0,3}(?:입금\s?)?계좌/,
  /\b(?:new|updated|changed|different)\s+(?:bank(?:ing)?|payment|wire)\s+(?:account|details|information|instructions)\b/i,
  /\bbank(?:ing)?\s+(?:account|details|information)\s+(?:has|have|was|were)\s+(?:been\s+)?(?:changed|updated)\b/i,
  /(?:账户|账号|帐户|帐号)(?:已|有)?\s{0,3}(?:变更|更改|更换)/,
];

export function saysPaymentChanged(text: string): boolean {
  const head = text.slice(0, BODY_SCAN_CHARS);
  return PAYMENT_CHANGE.some((re) => re.test(head));
}

function domainOf(address: string): string {
  return address
    .slice(address.lastIndexOf("@") + 1)
    .trim()
    .toLowerCase();
}

/** "mail.hanbit.co.kr" → "hanbit.co.kr": the part one owner registers. */
export function ownedDomain(domain: string): string {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const [second, top] = parts.slice(-2);
  const size = top.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return parts.slice(-size).join(".");
}

const brandOf = (domain: string): string => ownedDomain(domain).split(".")[0] ?? "";

/** One typed-over, added, dropped or swapped character apart. */
function oneSlipApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end += 1;
  }
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  if (left.length <= 1 && right.length <= 1) return true;
  return left.length === 2 && right.length === 2 && left[0] === right[1] && left[1] === right[0];
}

/** A different owner's domain that reads like `known`. */
export function resemblesDomain(candidate: string, known: string): boolean {
  const from = ownedDomain(candidate);
  const to = ownedDomain(known);
  if (!from || !to || from === to) return false;
  if (SHARED_MAIL_HOSTS.has(from) || SHARED_MAIL_HOSTS.has(to)) return false;
  const a = brandOf(from);
  const b = brandOf(to);
  if (b.length < MIN_BRAND_CHARS) return false;
  // The same name under another ending is often the same company (acme.com, acme.co.kr).
  if (a === b) return false;
  return a.split("-").includes(b) || oneSlipApart(a, b);
}

/** The reasons, given what is known about the sender. Pure. */
export function cautionFor(input: {
  sender: string;
  text: string;
  hasHistory: boolean;
  /** People the user wrote to, newest first, as the To header had them. */
  wroteTo: readonly string[];
}): MailCaution | null {
  if (input.hasHistory || !input.sender.includes("@")) return null;
  const domain = domainOf(input.sender);
  const similar = input.wroteTo.find((to) =>
    resemblesDomain(domain, domainOf(extractEmailAddress(to))),
  );
  const paymentChange = saysPaymentChanged(input.text);
  if (!similar && !paymentChange) return null;
  const address = similar ? extractEmailAddress(similar) : null;
  const reasons: MailCautionReason[] = [{ kind: "firstMail" }];
  if (address) reasons.push({ kind: "lookalikeDomain", knownDomain: domainOf(address) });
  if (paymentChange) reasons.push({ kind: "paymentChange" });
  return {
    reasons,
    knownContact: similar && address ? { name: displayNameOf(similar), address } : null,
  };
}

type CautionMail = {
  id: string;
  from: string;
  subject: string;
  body: string | null;
  receivedAt: Date;
};

/** A map that forgets: entries older than the TTL, and the oldest past `max`. */
class Recent<T> {
  private readonly rows = new Map<string, { at: number; value: Promise<T> }>();
  constructor(private readonly max: number) {}
  /** The kept value, or `read` once however many ask at the same time. A failure is not kept. */
  get(key: string, read: () => Promise<T>): Promise<T> {
    const hit = this.rows.get(key);
    if (hit && Date.now() - hit.at < CAUTION_TTL_MS) return hit.value;
    const value = read();
    this.rows.delete(key);
    this.rows.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (this.rows.get(key)?.value === value) this.rows.delete(key);
    });
    if (this.rows.size > this.max) {
      const oldest = this.rows.keys().next().value;
      if (oldest !== undefined) this.rows.delete(oldest);
    }
    return value;
  }
  clear(): void {
    this.rows.clear();
  }
}

const verdicts = new Recent<MailCaution | null>(1_000);
const correspondents = new Recent<readonly string[]>(50);

/** Tests only. */
export function clearCautions(): void {
  verdicts.clear();
  correspondents.clear();
}

/** Who the user wrote to lately, one entry per address, newest first. */
function wroteToLately(userId: string): Promise<readonly string[]> {
  return correspondents.get(userId, async () => {
    const sent = await prisma.sentMessage.findMany({
      where: { userId, OR: USER_SENT },
      orderBy: { sentAt: "desc" },
      take: CAUTION_SENT_SCAN,
      select: { to: true },
    });
    const byAddress = new Map<string, string>();
    for (const entry of sent.flatMap(({ to }) => splitAddressList(to))) {
      const address = extractEmailAddress(entry);
      if (address && !byAddress.has(address)) byAddress.set(address, entry);
    }
    return [...byAddress.values()];
  });
}

/** `column` holds exactly this address: alone, or in angle brackets after a name. */
const exactly = (address: string) => [
  { equals: escapeLikePattern(address), mode: "insensitive" as const },
  { contains: escapeLikePattern(`<${address}>`), mode: "insensitive" as const },
];

/**
 * The slow second look, only for a mail about to be flagged: rows written before
 * `fromAddress` existed, and mail sent longer ago than wroteToLately reads.
 */
async function hasOldHistory(userId: string, sender: string, before: Date): Promise<boolean> {
  const wrote = await prisma.sentMessage.findFirst({
    where: { userId, AND: [{ OR: USER_SENT }, { OR: exactly(sender).map((to) => ({ to })) }] },
    select: { id: true },
  });
  if (wrote) return true;
  const got = await prisma.emailMessage.findFirst({
    where: {
      userId,
      fromAddress: null,
      receivedAt: { lt: before },
      OR: exactly(sender).map((from) => ({ from })),
    },
    select: { id: true },
  });
  return got !== null;
}

/**
 * Read the sender's history with this user and judge the mail. One query at a
 * time, the indexed one first, and once per mail: the screen asks twice.
 */
export function mailCautionFor(userId: string, email: CautionMail): Promise<MailCaution | null> {
  return verdicts.get(`${userId}:${email.id}`, () => judge(userId, email));
}

/**
 * Which of these mails deserve a second look, for a whole page at once: at most
 * three queries. It reads the same facts as mailCautionFor but skips the slow
 * search for very old history, so it can name a mail the reader shows no note
 * on, never miss one.
 */
export async function cautionedAmong(
  userId: string,
  mails: readonly { id: string; sender: string; receivedAt: Date }[],
): Promise<Set<string>> {
  if (mails.length === 0) return new Set();
  const first = await prisma.emailMessage.groupBy({
    by: ["fromAddress"],
    where: { userId, fromAddress: { in: [...new Set(mails.map((mail) => mail.sender))] } },
    _min: { receivedAt: true },
  });
  const firstMailAt = new Map(first.map((row) => [row.fromAddress, row._min.receivedAt]));
  const wroteTo = await wroteToLately(userId);
  const wroteToAddresses = new Set(wroteTo.map((to) => extractEmailAddress(to)));
  const strangers = mails.filter((mail) => {
    const earliest = firstMailAt.get(mail.sender);
    const before = mail.receivedAt.getTime() - CAUTION_HISTORY_DAYS * DAY_MS;
    return !(earliest && earliest.getTime() < before) && !wroteToAddresses.has(mail.sender);
  });
  if (strangers.length === 0) return new Set();
  // The start of each body only: whole bodies of a page of mails are megabytes.
  const texts = await prisma.$queryRaw<{ id: string; subject: string; head: string | null }[]>`
    SELECT "id", "subject", left("body", ${BODY_SCAN_CHARS}::int) AS "head"
    FROM "EmailMessage"
    WHERE "userId" = ${userId} AND "id" IN (${Prisma.join(strangers.map((mail) => mail.id))})`;
  const textOf = new Map(texts.map((row) => [row.id, `${row.subject}\n${row.head ?? ""}`]));
  return new Set(
    strangers
      .filter((mail) => {
        const text = textOf.get(mail.id);
        // Gone meanwhile: nothing says it is safe.
        if (text === undefined) return true;
        return cautionFor({ sender: mail.sender, text, hasHistory: false, wroteTo }) !== null;
      })
      .map((mail) => mail.id),
  );
}

async function judge(userId: string, email: CautionMail): Promise<MailCaution | null> {
  const sender = extractEmailAddress(email.from);
  if (!sender.includes("@")) return null;
  const before = new Date(email.receivedAt.getTime() - CAUTION_HISTORY_DAYS * DAY_MS);
  const earlier = await prisma.emailMessage.findFirst({
    where: { userId, fromAddress: sender, receivedAt: { lt: before } },
    select: { id: true },
  });
  if (earlier) return null;
  const wroteTo = await wroteToLately(userId);
  const caution = cautionFor({
    sender,
    text: `${email.subject}\n${email.body ?? ""}`,
    hasHistory: wroteTo.some((to) => extractEmailAddress(to) === sender),
    wroteTo,
  });
  return caution && !(await hasOldHistory(userId, sender, before)) ? caution : null;
}

/**
 * Whether the user has no history with this sender, by the caution's own rules:
 * no mail from the address for CAUTION_HISTORY_DAYS, and none ever sent to it.
 */
export async function isStranger(
  userId: string,
  email: { from: string; receivedAt: Date },
): Promise<boolean> {
  const sender = extractEmailAddress(email.from);
  if (!sender.includes("@")) return false;
  const before = new Date(email.receivedAt.getTime() - CAUTION_HISTORY_DAYS * DAY_MS);
  const earlier = await prisma.emailMessage.findFirst({
    where: { userId, fromAddress: sender, receivedAt: { lt: before } },
    select: { id: true },
  });
  if (earlier) return false;
  const wroteTo = await wroteToLately(userId);
  if (wroteTo.some((to) => extractEmailAddress(to) === sender)) return false;
  return !(await hasOldHistory(userId, sender, before));
}

/** Whether the user, not Klorn on its own, ever wrote to this address. */
export async function hasWrittenTo(userId: string, from: string): Promise<boolean> {
  const sender = extractEmailAddress(from);
  const lately = await wroteToLately(userId);
  if (lately.some((to) => extractEmailAddress(to) === sender)) return true;
  const older = await prisma.sentMessage.findFirst({
    where: { userId, AND: [{ OR: USER_SENT }, { OR: exactly(sender).map((to) => ({ to })) }] },
    select: { id: true },
  });
  return older !== null;
}
