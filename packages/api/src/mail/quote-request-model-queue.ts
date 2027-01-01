/**
 * Who the model read (quote-request-model-read.ts) is asked about, when, and
 * what is remembered, for users QUOTE_REQUEST_MODEL_READ_ENABLED is open to.
 *
 * Today never waits for the model. It lists what classifyCustomerRequest reads
 * as before, plus the mails remembered here as requests; after answering it
 * hands over the mails from people that nothing has read yet
 * (quote-request-unread.ts), and they are read in the background, one at a
 * time for the whole process.
 *
 * Mail sorting comes first, and a read never takes a call from it. Reads are
 * counted apart (MAX_READS_PER_DAY), not in the user's shared background count,
 * and a part of the day is kept for new mail (READS_KEPT_FOR_NEW);
 * a read is let through only while the money for the rest of the day's sorting
 * is left after it (quote-request-read-room.ts); and it starts only when the
 * background pacer is idle and never queues in it. What sorting can meet is a
 * wait: a read holds a pacer slot for its one call, and reads may hold up to
 * half of the user's per-minute window, where sorting waits its turn.
 *
 * Answers outlive a restart: one AnalyticsEvent row per mail (as
 * routes/playground-daily-count.ts keeps its counts) with the mail's id, yes or
 * no, and where in the mail the asking sentence stands; for a website form's
 * mail also that it is one and where the visitor's address stands. No mail text. Rows go
 * with the account's data and after MODEL_READ_KEEP_DAYS
 * (quote-request-read-retention.ts).
 *
 * A data wipe or an account deletion empties the user's queue here
 * (forgetModelReads, user-deletion.ts). The fence trigger does not cover
 * AnalyticsEvent, so each read and each write also checks the database for a
 * wipe that came after the mail was handed over (privacy/account-write-check.ts).
 */

import { getUserUsage } from "../billing/quota-limiter.js";
import { prisma } from "../db.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { isBackgroundStopped, stoppable } from "../handover/stop-signal.js";
import { backgroundLlmPacer } from "../llm/background-pacer.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import { accountAllowsWork, writeUnlessWiped } from "../privacy/account-write-check.js";
import { logDbFailure } from "../report-db-failure.js";
import { withTimeout } from "../with-timeout.js";
import { workStartedAt } from "../work-context.js";
import { type CustomerRequest, classifyCustomerRequest } from "./customer-reply-deadline.js";
import { chineseQuoteDeadline, chineseReplyDeadline } from "./customer-request-zh.js";
import { priceRequestWordsOpen, readPriceRequestMail } from "./price-request-read.js";
import {
  type Complete,
  cutText,
  type FormRead,
  MODEL_READ_MAX_CHARS,
  type ModelReadMail,
  modelReadMail,
  modelReadModel,
  ownWords,
  quoteRequestModelReadOpenTo,
} from "./quote-request-model-read.js";

export const MODEL_READ_EVENT = "quote_request_read";
/** Bump when the prompt changes: older answers are then read again. */
const PROMPT_VERSION = 2;
const FORM_PROMPT_VERSION = 1;
/**
 * Reads started per user per UTC day: what 200 mails a day hold for the model,
 * so that a mailbox that busy every day is still read whole, and one busier for
 * a day is caught up on the next.
 */
export const MAX_READS_PER_DAY = 150;
/**
 * Of those, what only mail of the last 24 hours may use, so that a mailbox with
 * thousands of old mails does not spend the day before a new request comes. New
 * mail may use what older mail left; in the last hour of the day older mail may
 * use what is still there.
 */
export const READS_KEPT_FOR_NEW = 30;
const RELEASED_FROM_UTC_HOUR = 23;
/** Share of the user's per-minute window past which reads wait. */
const RPM_SHARE = 0.5;
/** How long a read waits before it looks for an idle pacer again. */
export const BUSY_RETRY_MS = 5_000;
/** After two failed calls in a row, or a spent allowance, how long this user's reads rest. */
export const FAILURE_PAUSE_MS = 10 * 60_000;
/** Stops that say nothing about the mail: a spent allowance, not a failed call. */
const NOT_THE_MAIL = new Set(["UserRateLimitedError", "DailyCostCapExceededError"]);
/** Least time between two searches for unread mail for one user. */
export const SEARCH_EVERY_MS = 60_000;
/** Answers kept in memory and loaded per user, newest first. */
export const MAX_ANSWERS_PER_USER = 5_000;
const MAX_USERS = 500;
const LOAD_TIMEOUT_MS = 2_000;
const DAY_MS = 86_400_000;
/** Past the 90 days Today looks back (CUSTOMER_REPLY_WINDOW_DAYS). */
export const MODEL_READ_KEEP_DAYS = 100;
const KEEP_MS = MODEL_READ_KEEP_DAYS * DAY_MS;

/** Of a mail asked about as a possible form's: whether it is one, and where in ownWords the visitor's address stands. */
interface FormAnswer {
  form?: boolean;
  addressAt?: number;
  addressLength?: number;
}
/** No, or yes with the place of the asking sentence in ownWords (-1: not found). */
type Answer = FormAnswer &
  (
    | { request: false /** The model's answer could not be read. */; unreadable?: true }
    | {
        request: true;
        at: number;
        length: number;
        /** Put here by rememberRequest, not by the model. */
        byRules?: true;
      }
  );

interface UserReads {
  answers: Map<string, Answer>;
  /** With when the work that handed the mail over began, for the wipe check. */
  waiting: Map<string, { mail: ModelReadMail; since: Date }>;
  /** Mails that are not to be asked about; looked at again the next day. */
  passedOver: Set<string>;
  /** Mails whose call failed once today; a second failure passes them over. */
  failedOnce: Set<string>;
  /** Whether the last call failed. */
  lastFailed: boolean;
  /** The user's data was wiped or the account deleted: keep nothing more. */
  gone: boolean;
  day: string;
  startedToday: number;
  /** Of those, mails older than a day. */
  startedOldToday: number;
  pausedUntil: number;
  /** The last read was held back to keep money for sorting. */
  unpaid: boolean;
  searchedAt: number;
}

const users = new Map<string, Promise<UserReads>>();
const ready = new Map<string, UserReads>();
let running = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let completeForTests: Complete | undefined;

const version = () => `${PROMPT_VERSION}:${modelReadModel()}`;
/** Answers to a website form's mail, read with a prompt of their own. */
const formVersion = () => `form${FORM_PROMPT_VERSION}:${modelReadModel()}`;
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

function readAnswer(meta: unknown): { emailId: string; answer: Answer } | null {
  if (typeof meta !== "object" || meta === null) return null;
  const { emailId, request, at, length, v } = meta as Record<string, unknown>;
  if (typeof emailId !== "string" || (v !== version() && v !== formVersion())) return null;
  const { form, addressAt, addressLength } = meta as Record<string, unknown>;
  const ofForm: FormAnswer = {
    ...(typeof form === "boolean" ? { form } : {}),
    ...(typeof addressAt === "number" && typeof addressLength === "number"
      ? { addressAt, addressLength }
      : {}),
  };
  if (request !== true) {
    const { unreadable } = meta as Record<string, unknown>;
    const doubt = unreadable === true ? { unreadable: true as const } : {};
    return { emailId, answer: { ...ofForm, request: false, ...doubt } };
  }
  return {
    emailId,
    answer: {
      ...ofForm,
      request: true,
      at: typeof at === "number" ? at : -1,
      length: typeof length === "number" ? length : 0,
    },
  };
}

async function load(userId: string): Promise<UserReads> {
  const now = Date.now();
  const rows = await prisma.analyticsEvent.findMany({
    where: { userId, event: MODEL_READ_EVENT, createdAt: { gte: new Date(now - KEEP_MS) } },
    orderBy: { createdAt: "desc" },
    take: MAX_ANSWERS_PER_USER,
    select: { meta: true, createdAt: true },
  });
  const day = utcDay(now);
  const today = rows.filter(({ createdAt }) => utcDay(+createdAt) === day);
  const mine: UserReads = {
    answers: new Map(),
    waiting: new Map(),
    passedOver: new Set(),
    failedOnce: new Set(),
    lastFailed: false,
    gone: false,
    day,
    startedToday: today.length,
    startedOldToday: today.filter(({ meta }) => (meta as { old?: unknown } | null)?.old === true)
      .length,
    pausedUntil: 0,
    unpaid: false,
    searchedAt: 0,
  };
  // Oldest first, so the newest answer for a mail stands.
  for (const { meta } of rows.reverse()) {
    const known = readAnswer(meta);
    if (known) mine.answers.set(known.emailId, known.answer);
  }
  return mine;
}

/**
 * Loads what is remembered for a user, once per process. Call it before
 * readCustomerRequestFor. Does nothing with the flag closed. When the answers
 * cannot be read in time, Today goes on without them, no read is started, and
 * the next call tries again.
 */
export async function loadModelReads(userId: string): Promise<void> {
  if (!quoteRequestModelReadOpenTo(userId) || ready.has(userId)) return;
  let loading = users.get(userId);
  if (!loading) {
    loading = load(userId);
    users.set(userId, loading);
    const mine = loading;
    mine.then(
      (reads) => {
        if (users.get(userId) !== mine) return;
        ready.set(userId, reads);
        if (ready.size > MAX_USERS) forgetOldest();
      },
      () => {
        if (users.get(userId) === mine) users.delete(userId);
      },
    );
  }
  try {
    await withTimeout(loading, LOAD_TIMEOUT_MS, "quote-request-read answers");
  } catch (err) {
    logDbFailure("[quote-request-read] answers not loaded", err);
  }
}

function forgetOldest(): void {
  const oldest = ready.keys().next().value;
  if (oldest === undefined) return;
  ready.delete(oldest);
  users.delete(oldest);
}

/**
 * Drops everything held for a user whose data is wiped or whose account is
 * deleted: waiting mail text, answers, and what a read already sent brings back.
 */
export function forgetModelReads(userId: string): void {
  const mine = ready.get(userId);
  if (mine) {
    mine.gone = true;
    mine.waiting.clear();
  }
  ready.delete(userId);
  users.delete(userId);
}

/** Mails remembered as requests, newest answer first. Empty with the flag closed. */
export function modelReadRequestIds(userId: string): string[] {
  if (!quoteRequestModelReadOpenTo(userId)) return [];
  const answers = ready.get(userId)?.answers ?? new Map<string, Answer>();
  return [...answers]
    .filter(([, { request }]) => request)
    .map(([id]) => id)
    .reverse();
}

/** Every mail an answer is held for. */
export const modelReadAnswered = (userId: string): string[] => [
  ...(ready.get(userId)?.answers.keys() ?? []),
];

/** Whether the model read this mail and said it is no request. An unreadable answer says nothing. */
export function modelReadSaidNo(userId: string, emailId: string): boolean {
  if (!quoteRequestModelReadOpenTo(userId)) return false;
  const answer = ready.get(userId)?.answers.get(emailId);
  return answer?.request === false && !answer.unreadable;
}

/**
 * The asking sentence of a mail the model read as a request, else null.
 * `modelOnly`: nor where rememberRequest put it there.
 */
function modelReadReason(mail: ModelReadMail, userId: string, modelOnly = false): string | null {
  if (!quoteRequestModelReadOpenTo(userId)) return null;
  const answer = ready.get(userId)?.answers.get(mail.id);
  if (!answer?.request || (modelOnly && answer.byRules)) return null;
  const own = ownWords(mail);
  const quoted = answer.at < 0 ? "" : own.slice(answer.at, answer.at + answer.length);
  return quoted || mail.subject.trim() || cutText(own, 240);
}

/**
 * What a customer mail asks for, as Today reads it for one user:
 * classifyCustomerRequest, then price-request-words.ts while
 * PRICE_REQUEST_WORDS_ENABLED is on (`byWords`), and where they find nothing and the flag is open to
 * the user, the model's remembered answer (`byModel`). With the flag closed
 * (or no user) this is classifyCustomerRequest. `chinese`
 * (CUSTOMER_REPLY_CHINESE_ENABLED): a Chinese request the model found gets the
 * deadline it states, and a known customer's Chinese mail that wants an answer
 * by a stated time is a request. `refused` (price-request-refused.ts): a stored
 * answer says the mail asks for no price, so its words are not believed.
 */
export function readCustomerRequestFor(
  row: ModelReadMail,
  receivedAt: Date,
  timeZone: string,
  quoteOnly: boolean,
  userId?: string,
  chinese = false,
  refused = false,
): (CustomerRequest & { byModel?: true; byWords?: true }) | null {
  const text = row.body || row.snippet || row.subject;
  const request = classifyCustomerRequest(text, receivedAt, timeZone, quoteOnly);
  if (request) return request;
  if (!refused && priceRequestWordsOpen()) {
    const asked = readPriceRequestMail(
      { subject: row.subject, text },
      receivedAt,
      timeZone,
      chinese,
    );
    if (asked) return { ...asked, byWords: true };
  }
  const reason = userId === undefined ? null : modelReadReason(row, userId, refused);
  if (reason === null) {
    return chinese && !quoteOnly ? chineseReplyDeadline(text, receivedAt, timeZone) : null;
  }
  const due = chinese ? chineseQuoteDeadline(text, reason, receivedAt, timeZone) : null;
  return due
    ? { kind: "dated", due: { ...due, reason, quote: true }, byModel: true }
    : { kind: "undated", reason, byModel: true };
}

function formAnswer(mail: ModelReadMail, read: FormRead | undefined): FormAnswer {
  if (!read) return {};
  const addressAt = read.address
    ? ownWords(mail).toLowerCase().indexOf(read.address.toLowerCase())
    : -1;
  if (!read.address || addressAt < 0) return { form: read.form };
  return { form: read.form, addressAt, addressLength: read.address.length };
}

/**
 * What the model said of a mail as a website form's: whether it is one, and the
 * place in ownWords of the address the visitor left. Undefined when it was not
 * asked, or not as a possible form's.
 */
export function modelReadForm(
  userId: string,
  emailId: string,
): { form: boolean; request: boolean; at?: number; length?: number } | undefined {
  const answer = quoteRequestModelReadOpenTo(userId)
    ? ready.get(userId)?.answers.get(emailId)
    : undefined;
  if (answer?.form === undefined) return undefined;
  const { form, request, addressAt: at, addressLength: length } = answer;
  return { form, request, at, length };
}

/** The model's remembered answer alone, for a mail whose words prove nothing (an automated sender's). */
export function modelReadRequest(
  row: ModelReadMail,
  userId?: string,
): (CustomerRequest & { byModel: true }) | null {
  const reason = userId === undefined ? null : modelReadReason(row, userId);
  return reason === null ? null : { kind: "undated", reason, byModel: true };
}

function roomToday(mine: UserReads): number {
  const today = utcDay(Date.now());
  if (mine.day !== today) {
    mine.day = today;
    mine.startedToday = 0;
    mine.startedOldToday = 0;
    mine.passedOver.clear();
    mine.failedOnce.clear();
  }
  return Math.max(0, MAX_READS_PER_DAY - mine.startedToday);
}

/** Of roomToday, what mail older than a day may use. */
function roomForOld(mine: UserReads): number {
  const room = roomToday(mine);
  if (new Date().getUTCHours() >= RELEASED_FROM_UTC_HOUR) return room;
  const limit = MAX_READS_PER_DAY - READS_KEPT_FOR_NEW;
  return Math.min(room, Math.max(0, limit - mine.startedOldToday));
}

/** Whether a mail came more than a day ago. One without a date counts as new. */
export const isOldForModel = ({ receivedAt }: { receivedAt?: Date }): boolean =>
  receivedAt !== undefined && Date.now() - receivedAt.getTime() > DAY_MS;

/**
 * How many unread mails to look for now, and how many of them may be older than
 * a day: none with the flag closed, the answers not loaded, the day's room used,
 * reads resting, or a search less than SEARCH_EVERY_MS ago; only new ones while
 * mails still wait, so that a new one never waits for the end of a long line. A
 * positive answer counts as a search.
 */
export function modelReadsWanted(userId: string): { all: number; old: number } {
  const mine = quoteRequestModelReadOpenTo(userId) ? ready.get(userId) : undefined;
  const now = Date.now();
  const none = { all: 0, old: 0 };
  if (!mine || now < mine.pausedUntil || now - mine.searchedAt < SEARCH_EVERY_MS) return none;
  const all = Math.max(0, roomToday(mine) - mine.waiting.size);
  if (all > 0) mine.searchedAt = now;
  return { all, old: mine.waiting.size ? 0 : roomForOld(mine) };
}

/**
 * Whether mails still wait to be read, or the first look for them has not run
 * yet: then what Today lists is not all there is. False while nothing is going
 * to read them (the day's room used, reads resting, no money left for them,
 * answers not loaded).
 */
export function modelReadsPending(userId: string): boolean {
  const mine = quoteRequestModelReadOpenTo(userId) ? ready.get(userId) : undefined;
  if (!mine || mine.unpaid || Date.now() < mine.pausedUntil || roomToday(mine) === 0) return false;
  return mine.waiting.size > 0 || mine.searchedAt === 0;
}

/** Whether a mail is handed over already and waits to be read. */
export const modelReadWaits = (userId: string, emailId: string): boolean =>
  ready.get(userId)?.waiting.has(emailId) ?? false;

/** Whether a search has nothing more to do with a mail: answered, or passed over today. */
export function modelReadSettled(userId: string, emailId: string): boolean {
  const mine = ready.get(userId);
  return !!mine && (mine.answers.has(emailId) || mine.passedOver.has(emailId));
}

/**
 * Mails a search looked at that are not to be asked about (an automated sender,
 * a mail Today lists or excludes anyway), so the next search starts after them.
 */
export function passOverForModel(userId: string, emailIds: Iterable<string>): void {
  const mine = ready.get(userId);
  for (const id of emailIds) mine?.passedOver.add(id);
}

/**
 * A mail classifyCustomerRequest reads but the page query does not name: listed
 * like the model's finds, at no call. The search stores it (quote-search-verdict.ts).
 */
export function rememberRequest(userId: string, emailId: string): void {
  if (!quoteRequestModelReadOpenTo(userId)) return;
  const answers = ready.get(userId)?.answers;
  if (!answers?.has(emailId))
    answers?.set(emailId, { request: true, at: -1, length: 0, byRules: true });
}

/** Hands mails over to be read in the background: new ones first, else in the order given. */
export function queueModelReads(userId: string, mails: readonly ModelReadMail[]): void {
  const mine = quoteRequestModelReadOpenTo(userId) ? ready.get(userId) : undefined;
  if (!mine) return;
  const since = workStartedAt();
  for (const { id, from, subject, body, snippet, receivedAt, ...marks } of mails) {
    const { form, formOnly, fromOwn, ownAddresses } = marks;
    if (mine.waiting.size >= MAX_READS_PER_DAY) break;
    if (mine.answers.has(id)) continue;
    const text = body === null ? null : cutText(body, MODEL_READ_MAX_CHARS);
    const asForm = {
      ...(form ? { form } : {}),
      ...(formOnly ? { formOnly } : {}),
      ...(fromOwn ? { fromOwn } : {}),
      ...(ownAddresses?.length ? { ownAddresses } : {}),
    };
    const when = receivedAt ? { receivedAt } : {};
    const mail = { id, from, subject, body: text, snippet, ...when, ...asForm };
    mine.waiting.set(id, { mail, since });
  }
  startNext();
}

function lookAgainLater(): void {
  if (retry) return;
  retry = setTimeout(() => {
    retry = undefined;
    startNext();
  }, BUSY_RETRY_MS);
  retry.unref?.();
}

/**
 * The mail to read next: the first new one, else the first of the others. Those
 * are dropped once their part of the day is used; a later Today load finds them.
 */
function nextWaiting(mine: UserReads) {
  let old: { mail: ModelReadMail; since: Date } | undefined;
  const room = roomForOld(mine);
  for (const [id, next] of mine.waiting) {
    if (!isOldForModel(next.mail)) return next;
    if (room > 0) old ??= next;
    else mine.waiting.delete(id);
  }
  return old;
}

function startNext(): void {
  if (running || retry) return;
  if (!mayStartBackgroundWork()) {
    // Nothing is lost: the next Today load on the live process finds them again.
    for (const mine of ready.values()) mine.waiting.clear();
    return;
  }
  for (const [userId, mine] of ready) {
    if (!mine.waiting.size) continue;
    if (!quoteRequestModelReadOpenTo(userId) || roomToday(mine) === 0) {
      // Nothing is lost: a later Today load finds these mails again.
      mine.waiting.clear();
      continue;
    }
    const { rpmUsed, rpmCap } = getUserUsage(userId);
    if (rpmUsed >= rpmCap * RPM_SHARE) continue;
    const { active, waiting } = backgroundLlmPacer.load();
    if (active > 0 || waiting > 0) break;
    const next = nextWaiting(mine);
    if (!next) continue;
    running = true;
    // To the back of the line: users take turns.
    ready.delete(userId);
    ready.set(userId, mine);
    void track(
      "quote-read",
      stoppable(() => read(userId, mine, next)),
    ).finally(() => {
      running = false;
      startNext();
    });
    return;
  }
  if ([...ready.values()].some(({ waiting }) => waiting.size)) lookAgainLater();
}

/** No reads for a while. Nothing is lost: a later Today load finds the mails again. */
function rest(mine: UserReads): void {
  mine.lastFailed = false;
  mine.pausedUntil = Date.now() + FAILURE_PAUSE_MS;
  mine.waiting.clear();
}

async function read(
  userId: string,
  mine: UserReads,
  { mail, since }: { mail: ModelReadMail; since: Date },
): Promise<void> {
  let sentence: string | null | undefined;
  let ofForm: FormAnswer = {};
  let called = false;
  const old = isOldForModel(mail);
  try {
    if (!(await accountAllowsWork(userId, since))) {
      // Wiped or deleted by another instance.
      mine.gone = true;
      mine.waiting.clear();
      if (ready.get(userId) === mine) forgetModelReads(userId);
      return;
    }
    const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
    const credentials = await getUserLlmCredentials(userId);
    const { moneyForRead } = await import("./quote-request-read-room.js");
    const paidFor = await moneyForRead(userId, credentials);
    // Forgotten while those were read.
    if (mine.gone) return;
    mine.unpaid = !paidFor;
    if (!paidFor) {
      console.warn("[quote-request-read] paused: the money left today is kept for mail sorting");
      return rest(mine);
    }
    mine.startedToday += 1;
    if (old) mine.startedOldToday += 1;
    called = true;
    const answered = await modelReadMail(mail, {
      userId,
      credentials,
      // Take a free pacer slot now or not at all: never in line with sorting.
      noWait: true,
      // Counted by MAX_READS_PER_DAY, never in the count sorting draws on.
      ownDailyLimit: true,
      ...(completeForTests ? { complete: completeForTests } : {}),
    });
    sentence = answered.sentence;
    ofForm = formAnswer(mail, answered.form);
  } catch (err) {
    // Ended by a stop: no failure of this mail. The next Today load finds it again.
    if (isBackgroundStopped(err)) return;
    if (err instanceof Error && err.name === "PacerBusyError") {
      // Nothing was sent. The mail keeps its place.
      mine.startedToday -= 1;
      if (old) mine.startedOldToday -= 1;
      lookAgainLater();
      return;
    }
    // Class and status only, no mail, address or user: with nothing listed, a
    // failure would else look like a day without requests.
    const allowanceSpent = err instanceof Error && NOT_THE_MAIL.has(err.name);
    if (allowanceSpent) logLlmFailure("[quote-request-read] paused, allowance spent", err);
    else if (called) logLlmFailure("[quote-request-read] call failed", err);
    else logLlmFailure("[quote-request-read] paused, failed before the call", err);
    // List nothing; a later Today load finds the mail again. A mail whose own
    // call fails twice is passed over for the day.
    if (called && !allowanceSpent) {
      if (mine.failedOnce.has(mail.id)) mine.passedOver.add(mail.id);
      else mine.failedOnce.add(mail.id);
      // One failure may be that mail's alone: go on with the next one.
      if (!mine.lastFailed) {
        mine.lastFailed = true;
        mine.waiting.delete(mail.id);
        return;
      }
    }
    // Two in a row, a spent allowance or the database.
    return rest(mine);
  }
  if (mine.gone) return;
  mine.lastFailed = false;
  // An unreadable answer is kept as "not a request": asking again would not help.
  const answer: Answer =
    typeof sentence === "string"
      ? {
          ...ofForm,
          request: true,
          at: sentence ? ownWords(mail).indexOf(sentence) : -1,
          length: sentence.length,
        }
      : {
          ...ofForm,
          request: false,
          // Else a count of "no" could not tell a no from an answer that was lost.
          ...(sentence === undefined ? { unreadable: true as const } : {}),
        };
  mine.waiting.delete(mail.id);
  mine.answers.set(mail.id, answer);
  if (mine.answers.size > MAX_ANSWERS_PER_USER) {
    const oldest = mine.answers.keys().next().value;
    if (oldest !== undefined) mine.answers.delete(oldest);
  }
  try {
    const kept = await writeUnlessWiped(userId, since, (tx) =>
      tx.analyticsEvent.create({
        data: {
          userId,
          event: MODEL_READ_EVENT,
          meta: {
            emailId: mail.id,
            ...answer,
            ...(old ? { old } : {}),
            v: mail.form ? formVersion() : version(),
          },
        },
      }),
    );
    if (!kept && ready.get(userId) === mine) forgetModelReads(userId);
  } catch (err) {
    // The answer still stands in this process; after a restart it is asked again.
    logDbFailure("[quote-request-read] answer not kept", err);
  }
}

/** Tests only: forget everything in memory, and optionally stand in for the model. */
export function resetQuoteRequestModelReads(complete?: Complete): void {
  users.clear();
  ready.clear();
  running = false;
  if (retry) clearTimeout(retry);
  retry = undefined;
  completeForTests = complete;
}
