/**
 * The People home (PEOPLE_HOME, on top of SHELL_V3; founder design v10): who is
 * waiting for the user, who the user is waiting for, and what one mail asks.
 *
 * Pure: no React, no DOM, so the api vitest suite can pin it (the web package
 * has no unit-test runner). The components live in components/people-home/.
 *
 * It arranges what the server already ranked (`GET /api/today/needs-you`) and
 * never recounts it: approvals and accounts are not people, so they get their
 * own tile and stay part of the one number.
 */

import type {
  AnswerChoice,
  DueSoonItem,
  LiveTier,
  NeedsYouItem,
  WaitingOnItemWire,
} from "@klorn/contract";
import { dayKeyIn } from "../components/calendar/zoned-time";
import { headlineTopic } from "./people-topic";

export { type PeopleHomeUser, peopleHomeOn } from "./people-home-flag";
export { headlineTopic, subjectTopic } from "./people-topic";
export { faceLetters, isPersonMail } from "./person-mail";

// ── People ──────────────────────────────────────────────────────────────

/** A mail that waits for the user, on its sender's face. */
export interface WaitingMail {
  emailId: string;
  title: string;
  why: string;
  kind: "replyDeadline" | "pushMail" | "meeting" | "queueMail";
  /** Its lane chip; null when the server did not say. */
  tier: LiveTier | null;
  /** The account the mail lives in (null = primary); every call threads it on. */
  inboxAccountId: string | null;
  inboxLabel: string | null;
  /** ISO arrival, when known. A reply deadline carries only its due time. */
  receivedAt: string | null;
  /** ISO deadline, when one was read from the mail. */
  dueAt: string | null;
  /** false: the mail does not give the deadline's hour, so only the day is said. */
  dueTimeKnown?: boolean;
  overdue: boolean;
  /** A system's notice: something to do elsewhere, nobody to answer. */
  notice?: true;
  /** Start times the mail offers for a meeting (ISO). */
  offeredTimes?: readonly string[];
  /** Answered already, and the quote they asked for has not gone out. */
  quoteOwed?: true;
}

export interface Person {
  /** Stable while the person stays in the strip; never put in a URL (it is an address). */
  key: string;
  name: string;
  address: string;
}

export interface PersonWaiting extends Person {
  side: "me";
  /** Best-ranked first; at least one. */
  mails: WaitingMail[];
}

export interface PersonAwaited extends Person {
  side: "them";
  /** Longest wait first; at least one. */
  sent: WaitingOnItemWire[];
}

export type HomePerson = PersonWaiting | PersonAwaited;

/** "Seo Yeon <a@b.c>" → name and address. A bare address is its own name. */
export function mailbox(value: string): { name: string; address: string } {
  const text = value.trim();
  const open = text.lastIndexOf("<");
  const close = text.indexOf(">", open);
  if (open === -1 || close === -1) return { name: text, address: text.toLowerCase() };
  const address = text
    .slice(open + 1, close)
    .trim()
    .toLowerCase();
  const name = text.slice(0, open).trim().replace(/^"|"$/g, "").trim();
  return { name: name || address, address };
}

/** The entries of a To header, split on commas outside quotes and angle brackets. */
export function recipients(value: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let angle = false;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle = true;
    else if (!quoted && ch === ">") angle = false;
    else if (ch === "," && !quoted && !angle) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

const MAIL_KINDS: ReadonlySet<string> = new Set([
  "replyDeadline",
  "pushMail",
  "meeting",
  "queueMail",
]);

function isMailItem(
  item: NeedsYouItem,
): item is NeedsYouItem & { kind: WaitingMail["kind"]; from: string } {
  return MAIL_KINDS.has(item.kind) && typeof item.from === "string" && item.from.trim() !== "";
}

/**
 * The people waiting for the user, one face each, in the server's order; a
 * person whose deadline is today or past comes first, soonest first.
 */
export function peopleWaiting(
  items: readonly NeedsYouItem[],
  due: readonly Pick<DueSoonItem, "emailId" | "dueAt" | "dueBucket" | "dueTimeKnown">[],
  clock: { now: Date; timeZone: string },
): PersonWaiting[] {
  const dueByMail = new Map(due.flatMap((d) => (d.emailId ? [[d.emailId, d] as const] : [])));
  const people = new Map<string, PersonWaiting>();
  for (const item of items) {
    if (!isMailItem(item)) continue;
    const { name, address } = mailbox(item.from);
    const known = dueByMail.get(item.sourceId);
    const deadline = item.kind === "replyDeadline";
    const mail: WaitingMail = {
      emailId: item.sourceId,
      title: item.title,
      why: item.why,
      kind: item.kind,
      tier: item.tier ?? null,
      inboxAccountId: item.inboxAccountId,
      inboxLabel: item.inboxLabel,
      receivedAt: deadline ? null : item.at,
      dueAt: (deadline ? item.at : null) ?? known?.dueAt ?? null,
      ...(deadline && { dueTimeKnown: item.dueTimeKnown }),
      ...(!deadline && known && { dueTimeKnown: known.dueTimeKnown }),
      overdue: item.overdue || known?.dueBucket === "overdue",
      ...(item.kind === "queueMail" && item.primaryAction === "open" && { notice: true as const }),
      ...(item.offeredTimes && { offeredTimes: item.offeredTimes }),
      ...(item.quoteStatus === "awaitingQuote" && { quoteOwed: true as const }),
    };
    const person = people.get(address);
    if (person) person.mails.push(mail);
    else people.set(address, { key: `me:${address}`, side: "me", name, address, mails: [mail] });
  }
  const urgency = (person: PersonWaiting): number => {
    const times = person.mails.flatMap((mail) =>
      // A QUEUE mail keeps its place below the urgent ones; its date still shows.
      mail.kind !== "queueMail" && isDueNow(mail, clock) && mail.dueAt
        ? [Date.parse(mail.dueAt)]
        : [],
    );
    return times.length > 0 ? Math.min(...times) : Number.POSITIVE_INFINITY;
  };
  // Array.sort is stable, so everyone without a deadline today keeps the server's order.
  return [...people.values()]
    .map((person) => ({ person, at: urgency(person) }))
    .sort((a, b) => (a.at === b.at ? 0 : a.at - b.at))
    .map(({ person }) => person);
}

/**
 * What still waits, of the rows the server lists. A mail answered or put off
 * here is hidden before the server's list says so (`hidden`). A request can stay
 * open after an answer ("Got it, quote coming today" is not the quote), so it
 * returns when a list read after the answer left (`left`, by mail, ms) says that
 * the quote is still owed. A list that does not say so brings nobody back.
 */
export function stillWaiting(
  items: readonly NeedsYouItem[],
  hidden: ReadonlySet<string>,
  left: ReadonlyMap<string, number>,
  readAt: number,
): NeedsYouItem[] {
  return items.filter(
    ({ quoteStatus, sourceId }) =>
      !hidden.has(sourceId) ||
      (quoteStatus === "awaitingQuote" &&
        readAt > (left.get(sourceId) ?? Number.POSITIVE_INFINITY)),
  );
}

/** The people the user waits for, longest wait first. */
export function peopleAwaited(items: readonly WaitingOnItemWire[]): PersonAwaited[] {
  const people = new Map<string, PersonAwaited>();
  for (const item of items) {
    // A group mail sits on its first recipient; the sheet says how many there were.
    const { name, address } = mailbox(recipients(item.to)[0] ?? "");
    if (!address) continue;
    const person = people.get(address);
    if (person) person.sent.push(item);
    else people.set(address, { key: `them:${address}`, side: "them", name, address, sent: [item] });
  }
  return [...people.values()];
}

/** The part of the one number that is not a person: approvals and accounts. */
export function otherNeeds(items: readonly NeedsYouItem[]): {
  approvals: number;
  accounts: number;
} {
  return {
    approvals: items.filter((item) => item.kind === "approval").length,
    accounts: items.filter((item) => item.kind === "account").length,
  };
}

/** Due soon, but not already on a waiting face. */
export function looseDeadlines<T extends Pick<DueSoonItem, "emailId">>(
  due: readonly T[],
  people: readonly PersonWaiting[],
): T[] {
  const shown = new Set(people.flatMap((person) => person.mails.map((mail) => mail.emailId)));
  return due.filter((item) => item.emailId === null || !shown.has(item.emailId));
}

/** Who the sheet shows: the user's pick while it is still here, else the first. */
export function selectedPerson(
  people: readonly HomePerson[],
  key: string | null,
): HomePerson | null {
  return people.find((person) => person.key === key) ?? people[0] ?? null;
}

/** What the user is writing an answer to; it stays open whatever the lists do. */
export interface HeldMail {
  person: HomePerson;
  /** `emailId`, or `gmailId` for a mail the user sent. */
  id: string;
}

/** The person as the lists have them now, with the held mail put back if it left. */
export function withHeld(live: HomePerson | null, held: HeldMail): HomePerson {
  const { person, id } = held;
  if (person.side === "me") {
    const now = live?.side === "me" ? live : null;
    const mail = person.mails.find((m) => m.emailId === id);
    if (!mail || now?.mails.some((m) => m.emailId === id)) return now ?? person;
    return { ...(now ?? person), mails: [...(now?.mails ?? []), mail] };
  }
  const now = live?.side === "them" ? live : null;
  const sent = person.sent.find((m) => m.gmailId === id);
  if (!sent || now?.sent.some((m) => m.gmailId === id)) return now ?? person;
  return { ...(now ?? person), sent: [...(now?.sent ?? []), sent] };
}

/** The answer being written: a ready-made one, the user's own, or a check with a known contact. */
export type Writing =
  | { kind: "choice"; choice: AnswerChoice }
  | { kind: "own" }
  /** Klorn's draft of a reply, in words of its own slot. */
  | { kind: "draft" }
  | { kind: "verify" };

/** One slot of words per answer, so trying another answer never overwrites one. */
export function writingKey(writing: Writing): string {
  return writing.kind === "choice" ? `choice:${writing.choice.label}` : writing.kind;
}

/** The language a mail is written in, for words Klorn adds to it. */
export function mailLanguage(text: string): "ko" | "zh" | "en" {
  if (/[가-힣]/.test(text)) return "ko";
  // Kana means Japanese, which Klorn has no words in.
  return /\p{Script=Han}/u.test(text) && !/[ぁ-ヿ]/.test(text) ? "zh" : "en";
}

/** Who comes after `key` among those waiting for the user; null when nobody is left. */
export function nextWaiting(
  people: readonly PersonWaiting[],
  key: string | null,
): PersonWaiting | null {
  const index = people.findIndex((person) => person.key === key);
  const rest = index === -1 ? people : [...people.slice(index + 1), ...people.slice(0, index)];
  return rest[0] ?? null;
}

// ── Words ───────────────────────────────────────────────────────────────

export interface Clock {
  now: Date;
  timeZone: string;
}

export interface TimeWords {
  key: string;
  vars?: Record<string, string>;
  /** Red is for today's deadline and what is past it, nothing else. */
  urgent: boolean;
}

const DAY_MS = 86_400_000;

/** Whole calendar days from today to `at` in the zone (negative = past). */
export function daysFromToday(at: Date, { now, timeZone }: Clock): number {
  const day = (date: Date) => Date.parse(`${dayKeyIn(date, timeZone)}T00:00:00Z`);
  return Math.round((day(at) - day(now)) / DAY_MS);
}

export function isDueNow(mail: Pick<WaitingMail, "dueAt" | "overdue">, clock: Clock): boolean {
  if (mail.overdue) return true;
  const due = mail.dueAt ? new Date(mail.dueAt) : null;
  return due !== null && !Number.isNaN(due.getTime()) && daysFromToday(due, clock) <= 0;
}

function format(at: Date, locale: string, timeZone: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(at);
}

const timeOf = (at: Date, locale: string, { timeZone }: Clock) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, minute: "numeric" }).format(at);
  // "6 PM" / "오후 6시" on the hour, minutes only when there are any.
  return Number(parts) === 0
    ? format(at, locale, timeZone, { hour: "numeric" })
    : format(at, locale, timeZone, { hour: "numeric", minute: "2-digit" });
};

/** "오후 2:30" for an ISO time; empty when it is none. */
export function timeWords(value: string, locale: string, clock: Clock): string {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? "" : timeOf(at, locale, clock);
}

/** A deadline given as a day only is stored as its last minute. */
const isEndOfDay = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(at) ===
  "23:59";

/** The line under a face: the deadline when there is one, else when it came. */
export function whenWords(
  mail: Pick<WaitingMail, "dueAt" | "dueTimeKnown" | "overdue" | "receivedAt">,
  locale: string,
  clock: Clock,
): TimeWords | null {
  const due = mail.dueAt ? new Date(mail.dueAt) : null;
  if (mail.overdue) return { key: "peopleHome.when.overdue", urgent: true };
  if (due && !Number.isNaN(due.getTime())) {
    const days = daysFromToday(due, clock);
    if (days < 0) return { key: "peopleHome.when.overdue", urgent: true };
    if (days === 0 && (mail.dueTimeKnown === false || isEndOfDay(due, clock.timeZone))) {
      return { key: "peopleHome.when.dueTodayOnly", urgent: true };
    }
    if (days === 0) {
      return {
        key: "peopleHome.when.dueToday",
        vars: { time: timeOf(due, locale, clock) },
        urgent: true,
      };
    }
    if (days === 1) return { key: "peopleHome.when.dueTomorrow", urgent: false };
    return {
      key: "peopleHome.when.dueOn",
      vars: { date: format(due, locale, clock.timeZone, { month: "short", day: "numeric" }) },
      urgent: false,
    };
  }
  const came = mail.receivedAt ? new Date(mail.receivedAt) : null;
  if (!came || Number.isNaN(came.getTime())) return null;
  const days = daysFromToday(came, clock);
  if (days >= 0) {
    return {
      key: "peopleHome.when.today",
      vars: { time: timeOf(came, locale, clock) },
      urgent: false,
    };
  }
  if (days === -1) return { key: "peopleHome.when.yesterday", urgent: false };
  return {
    key: "peopleHome.when.on",
    vars: { date: format(came, locale, clock.timeZone, { month: "short", day: "numeric" }) },
    urgent: false,
  };
}

/** A row of the mail list, as far as its deadline goes. */
export interface DeadlineSource {
  id: string;
  v3?: { due: string | null; dueBucket?: string | null; dueTimeKnown?: boolean };
}

/**
 * A mail's deadline in words, for the mail table: what the strip says about it,
 * else "Due soon", else what the judge read. Never when it came.
 */
export function deadlineWords(
  email: DeadlineSource,
  known: {
    waiting: readonly PersonWaiting[];
    deadlines: readonly Pick<DueSoonItem, "emailId" | "dueAt" | "dueBucket" | "dueTimeKnown">[];
  },
  locale: string,
  clock: Clock,
): TimeWords | null {
  const words = (dueAt: string | null, overdue: boolean, dueTimeKnown?: boolean) =>
    dueAt || overdue
      ? whenWords({ dueAt, overdue, dueTimeKnown, receivedAt: null }, locale, clock)
      : null;
  for (const person of known.waiting) {
    const mail = person.mails.find((m) => m.emailId === email.id);
    const said = mail && words(mail.dueAt, mail.overdue, mail.dueTimeKnown);
    if (said) return said;
  }
  const soon = known.deadlines.find((item) => item.emailId === email.id);
  if (soon) return words(soon.dueAt, soon.dueBucket === "overdue", soon.dueTimeKnown);
  // No bucket: the server keeps deadlines out of the list for this user.
  if (!email.v3?.dueBucket) return null;
  return words(email.v3.due, email.v3.dueBucket === "overdue", email.v3.dueTimeKnown);
}

export type Headline = { key: string; count: string; topic?: string };

/** Somebody there waits for no answer: a system's notice asks for a deed. */
export function needsDeed(people: readonly PersonWaiting[]): boolean {
  return people.some((person) => person.mails.some((mail) => mail.notice));
}

/** The two-line headline: today's deadlines, else who waits, else nothing. */
export function headline(
  input: {
    loading: boolean;
    failed: boolean;
    /** A source could not be read: a zero is then not a zero. */
    incomplete: boolean;
    people: readonly PersonWaiting[];
    others: number;
  },
  clock: Clock,
  locale: string,
): Headline {
  const dueMails = input.people.flatMap((p) => p.mails).filter((mail) => isDueNow(mail, clock));
  const due = dueMails.length;
  // One mail due today, and its subject names the matter: say it instead of "1".
  const [only] = dueMails;
  if (
    due === 1 &&
    !only.overdue &&
    only.dueAt &&
    daysFromToday(new Date(only.dueAt), clock) === 0
  ) {
    const topic = headlineTopic(only.title, locale);
    if (topic) return { key: "peopleHome.headline.due.topic", count: "1", topic };
  }
  if (due > 0)
    return { key: `peopleHome.headline.due.${due === 1 ? "one" : "many"}`, count: `${due}` };
  const waiting = input.people.length;
  if (waiting > 0 && needsDeed(input.people)) {
    return { key: "peopleHome.headline.turn", count: `${waiting}` };
  }
  if (waiting > 0) {
    return {
      key: `peopleHome.headline.waiting.${waiting === 1 ? "one" : "many"}`,
      count: `${waiting}`,
    };
  }
  if (input.loading) return { key: "peopleHome.headline.loading", count: "0" };
  if (input.failed || input.incomplete) return { key: "peopleHome.headline.unknown", count: "0" };
  if (input.others > 0) return { key: "peopleHome.headline.check", count: `${input.others}` };
  return { key: "peopleHome.headline.none", count: "0" };
}

// ── The mail ────────────────────────────────────────────────────────────

/** Characters of the mail shown before "Read the whole mail". */
export const LETTER_CHARS = 1_400;

const QUOTE_START =
  /^(?:>|-{2,}\s*(?:original message|forwarded message|원본 메일|원본 메시지)|on .{4,120} wrote:$|.{4,120}(?:님이|님께서) (?:작성|쓰|보내).{0,12}[:：]$|(?:from|보낸 ?사람|发件人) ?[:：] )/i;

/** The new part of a mail as paragraphs: the quoted thread below it is left out. */
export function letterParagraphs(body: string): { paragraphs: string[]; cut: boolean } {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const quote = lines.findIndex((line) => QUOTE_START.test(line.trim()));
  // A mail that opens with a quote is all there is to read.
  const own =
    quote > 0 && lines.slice(0, quote).some((l) => l.trim()) ? lines.slice(0, quote) : lines;
  const paragraphs = own
    .join("\n")
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  const shown: string[] = [];
  let used = 0;
  for (const part of paragraphs) {
    const room = LETTER_CHARS - used;
    if (room <= 0) return { paragraphs: shown, cut: true };
    if (part.length > room) {
      shown.push(`${part.slice(0, room).trimEnd()}…`);
      return { paragraphs: shown, cut: true };
    }
    shown.push(part);
    used += part.length;
  }
  return { paragraphs: shown, cut: own.length < lines.length };
}

export interface TextRun {
  /** Offset in the paragraph: a stable React key. */
  at: number;
  text: string;
  marked: boolean;
}

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Split a paragraph at the quoted phrases; whitespace in the mail may differ. */
export function markRuns(paragraph: string, phrases: readonly string[]): TextRun[] {
  const alternatives = phrases
    .map((phrase) => phrase.trim().split(/\s+/).filter(Boolean).map(escapeRe).join("\\s+"))
    .filter(Boolean)
    // Longest first, so a phrase inside another does not cut it short.
    .sort((a, b) => b.length - a.length);
  if (alternatives.length === 0) return [{ at: 0, text: paragraph, marked: false }];
  const runs: TextRun[] = [];
  let at = 0;
  for (const match of paragraph.matchAll(new RegExp(alternatives.join("|"), "g"))) {
    if (match.index > at) runs.push({ at, text: paragraph.slice(at, match.index), marked: false });
    runs.push({ at: match.index, text: match[0], marked: true });
    at = match.index + match[0].length;
  }
  if (at < paragraph.length) runs.push({ at, text: paragraph.slice(at), marked: false });
  return runs;
}

/** Longer than this is a sentence, not a heading. */
const HEADING_MAX = 40;

/**
 * What a file says, in two lines: where the change the mail is about stands in
 * it, else how it begins. The file's own words; null when none were read.
 */
export function filePreview(
  text: string | null | undefined,
  change: { to: string } | null,
): { heading: string | null; runs: TextRun[] } | null {
  const lines = (text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const phrases = change?.to.trim() ? [change.to] : [];
  const found = lines.findIndex((line) => markRuns(line, phrases).some((run) => run.marked));
  const at = found >= 0 ? found : lines.length > 1 && lines[0].length <= HEADING_MAX ? 1 : 0;
  const above = at > 0 ? lines[at - 1] : null;
  return {
    heading: above && above.length <= HEADING_MAX ? above : null,
    runs: markRuns(lines[at], phrases),
  };
}

/** So much of a clause stands before the change; more is cut at a word. */
const CLAUSE_LEAD_MAX = 48;

/** A clause's words before the change, short enough that the change is on screen. */
export function clauseLead(before: string): string {
  if (before.length <= CLAUSE_LEAD_MAX) return before;
  const end = before.slice(-CLAUSE_LEAD_MAX);
  const space = end.indexOf(" ");
  return `…${space >= 0 && space < end.length - 1 ? end.slice(space + 1) : end}`;
}

/** "PDF" for "contract.pdf"; the type's own word when the name has no ending. */
export function fileKind(filename: string, mimeType: string): string {
  const ending = /\.([a-z0-9]{1,5})$/i.exec(filename.trim())?.[1];
  return (ending ?? mimeType.split("/").pop() ?? "").toUpperCase();
}

/** "45일" − "30일" = "+15일", only when both are one number in the same unit. */
export function changeStep(from: string, to: string): { by: string; more: boolean } | null {
  const parse = (value: string) =>
    /^([^\d-]*)(\d{1,3}(?:,\d{3})+|\d+)(?![\d.,:/-])(\D*)$/.exec(value.trim());
  const a = parse(from);
  const b = parse(to);
  if (!a || !b || a[1] !== b[1] || a[3] !== b[3] || !(a[1] + a[3]).trim()) return null;
  // "3월" → "5월" or "2시" → "4시" is a move, not an amount.
  if (/^\s*(?:월|시|분|月|点|时|:|am|pm)/i.test(a[3])) return null;
  const step = Number(b[2].replaceAll(",", "")) - Number(a[2].replaceAll(",", ""));
  if (!Number.isSafeInteger(step) || step === 0) return null;
  return { by: `${a[1]}${Math.abs(step).toLocaleString("en-US")}${a[3]}`, more: step > 0 };
}

/** "Re: subject", once. */
export function replySubject(subject: string): string {
  return /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`;
}

// ── The answer to a question ──

const LEAD_MAX = 60;

/**
 * An answer's first sentence, to be set large above the rest. Only plain words:
 * a list, a table, a link or anything marked up stays where the answer has it.
 * A source mark right after the sentence moves to the start of the rest.
 */
export function splitLead(answer: string): { text: string; rest: string } | null {
  const content = answer.trim();
  const end = content.indexOf("\n");
  const line = end < 0 ? content : content.slice(0, end);
  if (/^(?:[#>|*+-]|\d+[.)]\s)/.test(line) || /[*_`[\]<>|]/.test(line.replace(/\[S\d{1,2}\]/g, "")))
    return null;
  const sentence = /^[^[]{4,}?[.!?。！？](?=\s|$|\[S\d)/.exec(line)?.[0] ?? null;
  const next = content.charAt(end + 1);
  // A line without a full stop is a sentence only when a blank line ends it.
  const text = sentence ?? (/\[S\d/.test(line) || (end >= 0 && next !== "\n") ? null : line);
  if (!text || text.length > LEAD_MAX) return null;
  return { text: text.replace(/[.。]$/, ""), rest: content.slice(text.length).trim() };
}
