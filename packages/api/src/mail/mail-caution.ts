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
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { displayNameOf, extractEmailAddress, splitAddressList } from "./email-address.js";

/** Sent mail read to learn which domains the user writes to. */
export const CAUTION_SENT_SCAN = 500;
/** Earlier mail counts as history only this long before the mail being read. */
export const CAUTION_HISTORY_DAYS = 14;
/** Rows read per substring match before the exact comparison. */
const MATCH_SCAN = 50;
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

/** Read the sender's history with this user and judge the mail. */
export async function mailCautionFor(
  userId: string,
  email: { id: string; from: string; subject: string; body: string | null; receivedAt: Date },
): Promise<MailCaution | null> {
  const sender = extractEmailAddress(email.from).toLowerCase();
  if (!sender.includes("@")) return null;
  const like = { contains: escapeLikePattern(sender), mode: "insensitive" as const };
  const [earlier, writtenTo, sent] = await Promise.all([
    prisma.emailMessage.findMany({
      where: {
        userId,
        id: { not: email.id },
        from: like,
        receivedAt: { lt: new Date(email.receivedAt.getTime() - CAUTION_HISTORY_DAYS * DAY_MS) },
      },
      orderBy: { receivedAt: "asc" },
      take: MATCH_SCAN,
      select: { from: true },
    }),
    prisma.sentMessage.findMany({
      where: { userId, to: like, OR: USER_SENT },
      orderBy: { sentAt: "desc" },
      take: MATCH_SCAN,
      select: { to: true },
    }),
    prisma.sentMessage.findMany({
      where: { userId, OR: USER_SENT },
      orderBy: { sentAt: "desc" },
      take: CAUTION_SENT_SCAN,
      select: { to: true },
    }),
  ]);
  const isSender = (value: string) => extractEmailAddress(value) === sender;
  const wroteTo = sent.flatMap(({ to }) => splitAddressList(to));
  return cautionFor({
    sender,
    text: `${email.subject}\n${email.body ?? ""}`,
    hasHistory:
      earlier.some(({ from }) => isSender(from)) ||
      writtenTo.some(({ to }) => splitAddressList(to).some(isSender)),
    wroteTo,
  });
}
