/**
 * When the value question (value-ask.ts) is asked, for users VALUE_MODEL_READ_ENABLED
 * is open to: once for a new mail that may hold a coupon or a bill, in the background,
 * one mail at a time for the whole process. For a bill, up to EARLIER_ASKED of the same
 * sender's earlier ones are asked about too, once each, so that there is something to
 * compare with.
 *
 * The rules decide first and at once (kept-coupons.ts, kept-bills.ts). The answer
 * corrects what they kept. Without an answer (no money left, a failed call, a restart)
 * what the rules decided stands, and the mail is not asked about later.
 *
 * It cannot touch a mail's lane or delay it: it starts after the lane is set and the
 * notification went out, writes to
 * KeptCoupon, KeptBill and its own AnalyticsEvent rows, and no lane rule reads those.
 *
 * Each question counts into the user's own daily allowance, on every plan, like any other
 * background call, so it adds nothing to what a user can cost in a day. It has a small
 * share of that to itself, VALUE_ASK_DAILY_CENTS, so that chat and summaries keep the
 * rest; when either is used up, the rules go on alone. Sorting keeps its share: the
 * judge's reserve (JUDGE_BUDGET_RESERVE_CENTS), or without one the second half of the
 * day's allowance.
 *
 * Nobody waits for one user: a user has at most MAX_WAITING_PER_USER mails in line, a
 * mail whose user is busy goes to its end, and failed calls stop their own user only.
 *
 * What waits is held in memory only, and is dropped when the user's data is wiped or the
 * account deleted (forgetValueAsks, user-deletion.ts). Each call and each write also
 * checks the database for a wipe (privacy/account-write-check.ts).
 */

import { AsyncResource } from "node:async_hooks";
import { checkCostGate } from "../billing/cost-guard.js";
import { estimatePrebillCents } from "../billing/llm-usage.js";
import { getUserUsage } from "../billing/quota-limiter.js";
import {
  billCompareOpenTo,
  couponKeepOpenTo,
  JUDGE_BUDGET_RESERVE_CENTS,
  valueAskOpenTo,
} from "../config.js";
import { prisma } from "../db.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { isBackgroundStopped, stoppable } from "../handover/stop-signal.js";
import { backgroundLlmPacer } from "../llm/background-pacer.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import { accountAllowsWork } from "../privacy/account-write-check.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { localDateKey } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import { workStartedAt } from "../work-context.js";
import { BILL_BODY_CHARS } from "./bill-facts.js";
import { earlierBillMails, type OpenBill, readToldBill } from "./bill-note.js";
import { settleBill } from "./kept-bills.js";
import { type ArrivedCouponMail, settleCoupon } from "./kept-coupons.js";
import { readMarkup } from "./mail-markup.js";
import type { Complete } from "./quote-request-model-read.js";
import { isSuspectedFraud } from "./suspected-fraud.js";
import { keepAnswer, VALUE_ASK_EVENT } from "./told-totals.js";
import { askValue, maskMail, type ValueAnswer, valueAskModel, valueHints } from "./value-ask.js";

/**
 * What the questions may take of one user's daily allowance, in cents, by the price the
 * allowance is charged at least for a call: about 22 calls. What was asked before a
 * restart is counted from the remembered answers.
 */
export const VALUE_ASK_DAILY_CENTS = 1;
/** Calls per user and UTC day, whatever they cost; earlier bills included. */
export const MAX_ASKS_PER_DAY = 60;
/** Waiting for the whole process: about 1 MB of mail text at most. */
export const MAX_WAITING = 50;
export const MAX_WAITING_PER_USER = 10;
const EARLIER_ASKED = 3;
/** Share of the user's per-minute window past which a question waits. */
const RPM_SHARE = 0.5;
export const BUSY_RETRY_MS = 5_000;
/** Five minutes for a free moment; then the rules' answer stands. */
const MAX_TRIES = 60;
/** After two failed calls in a row the user's mails are not asked about for this long. */
export const FAILURE_PAUSE_MS = 10 * 60_000;
/** Failures of this many users with no answer between: the provider is down. All wait. */
const FAILING_USERS = 3;
export const OUTAGE_REST_MS = 60_000;
const ANSWER_MS = 30_000;
/** Mail older than this is a first sync's, not news. */
const NEWS_MS = 14 * 86_400_000;

export interface ArrivedMail extends Omit<ArrivedCouponMail, "dmarcPass" | "accountId"> {
  id: string;
  snippet: string | null;
  fromAddress: string | null;
  linkedInboxAccountId: string | null;
  dmarcPass: boolean | null;
}

interface Job {
  userId: string;
  emailId: string;
  /** Runs in the work the mail came with, for the wipe fence. "busy": try again later. */
  run: () => Promise<"busy" | undefined>;
  busySince?: number;
}

let waiting: Job[] = [];
let working = false;
/** Calls made for each user today. */
const callsToday = new Map<string, number>();
let day = "";
/** Failed calls in a row, and until when the user's mails are left alone. */
const failing = new Map<string, { inARow: number; until: number }>();
const failingUsers = new Set<string>();
let restUntil = 0;
/** Counts up at each wipe, so that work already begun for the user stops. */
const forgotten = new Map<string, number>();
let completeForTests: Complete | undefined;
let retryMs = BUSY_RETRY_MS;

export function forgetValueAsks(userId: string): void {
  waiting = waiting.filter((job) => job.userId !== userId);
  forgotten.set(userId, (forgotten.get(userId) ?? 0) + 1);
}

const paused = (userId: string): boolean => (failing.get(userId)?.until ?? 0) > Date.now();

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
function countCalls(userId: string, more: number): void {
  callsToday.set(userId, Math.max(0, (callsToday.get(userId) ?? 0) + more));
}

/** Whether the user's share of the day leaves room for one more call. */
async function roomToday(userId: string): Promise<boolean> {
  const today = dayOf(new Date());
  if (day !== today) {
    day = today;
    callsToday.clear();
  }
  if (!callsToday.has(userId)) {
    const asked = await prisma.analyticsEvent.count({
      where: { userId, event: VALUE_ASK_EVENT, createdAt: { gte: new Date(today) } },
    });
    countCalls(userId, asked);
  }
  const calls = callsToday.get(userId) ?? 0;
  const cents = (calls + 1) * estimatePrebillCents(valueAskModel());
  return calls < MAX_ASKS_PER_DAY && cents <= VALUE_ASK_DAILY_CENTS;
}

/** Hands a new mail over; does nothing for one that cannot hold a coupon or a bill. */
export function queueValueAsk(userId: string, mail: ArrivedMail): boolean {
  if (!valueAskOpenTo(userId) || mail.dmarcPass !== true || !mail.fromAddress) return false;
  if (Date.now() - mail.receivedAt.getTime() > NEWS_MS || paused(userId)) return false;
  const hints = valueHints(mail);
  const wanted = { gift: couponKeepOpenTo(userId), bill: billCompareOpenTo(userId) };
  // Worth the question for one of the two; the answer to both is used, as it is paid for.
  if (!(hints.gift && wanted.gift) && !(hints.bill && wanted.bill)) return false;
  if (waiting.length >= MAX_WAITING || waiting.some((job) => job.emailId === mail.id)) return false;
  if (waiting.filter((job) => job.userId === userId).length >= MAX_WAITING_PER_USER) return false;
  // The markup is small, the HTML is not: read it now, and let it go.
  const { offer } = readMarkup(mail.html);
  const { html: _html, ...kept } = mail;
  const held = { ...kept, body: mail.body?.slice(0, BILL_BODY_CHARS) ?? null, offer };
  const generation = forgotten.get(userId) ?? 0;
  waiting.push({
    userId,
    emailId: mail.id,
    run: AsyncResource.bind(handler(userId, held, wanted, generation)),
  });
  void work();
  return true;
}

async function work(): Promise<void> {
  if (working) return;
  working = true;
  try {
    let busyInARow = 0;
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      if ((await job.run()) !== "busy") {
        busyInARow = 0;
        continue;
      }
      // To the end of the line; a pause only when nobody in it could be asked.
      job.busySince ??= Date.now();
      if (Date.now() - job.busySince < MAX_TRIES * retryMs) waiting.push(job);
      busyInARow += 1;
      if (busyInARow >= waiting.length) {
        busyInARow = 0;
        await pause(retryMs);
      }
    }
  } finally {
    working = false;
  }
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

type Asked = { subject: string; from: string; body: string | null; id: string; receivedAt: Date };

/** One question about one mail, remembered. null: it was not asked, or not answered. */
async function ask(
  userId: string,
  mail: Asked,
  since: Date,
  stopped: () => boolean,
): Promise<ValueAnswer | "busy" | null> {
  if (stopped() || paused(userId)) return null;
  if (!valueAskOpenTo(userId) || !mayStartBackgroundWork()) return null;
  if (Date.now() < restUntil) return "busy";
  const { rpmUsed, rpmCap } = getUserUsage(userId);
  const { active, waiting: inLine } = backgroundLlmPacer.load();
  if (rpmUsed >= rpmCap * RPM_SHARE || active > 0 || inLine > 0) return "busy";
  return track(
    "value-ask",
    stoppable(() => askNow(userId, mail, since, stopped)),
  );
}

/** Two in a row stop their own user; those of several users make everybody wait a little. */
function noteFailure(userId: string): void {
  const inARow = (failing.get(userId)?.inARow ?? 0) + 1;
  if (inARow >= 2) {
    failing.set(userId, { inARow: 0, until: Date.now() + FAILURE_PAUSE_MS });
    waiting = waiting.filter((job) => job.userId !== userId);
  } else {
    failing.set(userId, { inARow, until: 0 });
  }
  failingUsers.add(userId);
  if (failingUsers.size >= FAILING_USERS) {
    failingUsers.clear();
    restUntil = Date.now() + OUTAGE_REST_MS;
  }
}

/** The model's client, counting every call that reaches it: an empty answer is asked twice. */
async function counted(userId: string): Promise<Complete> {
  const complete =
    completeForTests ??
    ((await import("../llm/openai.js")).createCompletion as unknown as Complete);
  return async (params, options) => {
    countCalls(userId, 1);
    try {
      return await complete(params, options);
    } catch (err) {
      if (err instanceof Error && NOTHING_SENT.has(err.name)) countCalls(userId, -1);
      throw err;
    }
  };
}

const ALLOWANCE_SPENT = new Set(["UserRateLimitedError", "DailyCostCapExceededError"]);
const NOTHING_SENT = new Set([...ALLOWANCE_SPENT, "PacerBusyError"]);

/** With a reserve the gates of the call itself hold back what is the judge's. */
async function leavesRoomForSorting(userId: string): Promise<boolean> {
  if (JUDGE_BUDGET_RESERVE_CENTS > 0) return true;
  const { backgroundDailyUsed, backgroundDailyCap } = getUserUsage(userId);
  if (backgroundDailyUsed >= backgroundDailyCap / 2) return false;
  const { allowed, usedCents, capCents } = await checkCostGate(userId);
  return allowed && (capCents <= 0 || usedCents < capCents / 2);
}

async function askNow(
  userId: string,
  mail: Asked,
  since: Date,
  stopped: () => boolean,
): Promise<ValueAnswer | "busy" | null> {
  let answer: ValueAnswer;
  try {
    if (!(await accountAllowsWork(userId, since))) {
      forgetValueAsks(userId);
      return null;
    }
    if (!(await roomToday(userId))) return null;
    const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
    const credentials = await getUserLlmCredentials(userId);
    // Nothing of a suspected fraud is kept, so there is nothing to ask.
    if (await isSuspectedFraud(userId, mail)) return null;
    if (!(await leavesRoomForSorting(userId)) || stopped()) return null;
    const receivedDay = localDateKey(mail.receivedAt, await getUserTimeZone(userId));
    answer = await askValue(maskMail(mail), receivedDay, {
      userId,
      credentials,
      // Take a free pacer slot now or not at all: never in line with sorting.
      noWait: true,
      // One try, and an answer that takes this long is none.
      request: { maxRetries: 0, signal: AbortSignal.timeout(ANSWER_MS) },
      complete: await counted(userId),
    });
    failing.delete(userId);
    failingUsers.clear();
  } catch (err) {
    if (err instanceof Error && err.name === "PacerBusyError") return "busy";
    // Broken off by a stop: not asked, and no failure.
    if (isBackgroundStopped(err)) return null;
    // The day's allowance is used up: nothing was sent, and nothing is wrong.
    if (err instanceof Error && ALLOWANCE_SPENT.has(err.name)) return null;
    // Class and status only: no mail, no address, no code.
    logLlmFailure("[value-ask] not answered", err);
    noteFailure(userId);
    // Asked once is asked: an earlier bill is not tried again with the next one.
    if (!stopped()) {
      await keepAnswer(userId, mail, { bill: undefined, gift: "unusable" }, since);
    }
    return null;
  }
  if (stopped()) return null;
  const gift = answer.gift === undefined ? "unusable" : answer.gift ? "yes" : "no";
  const kept = await keepAnswer(userId, mail, { bill: answer.bill, gift }, since);
  return kept && !stopped() ? answer : null;
}

/** The earlier bills whose amount the rules cannot read, asked about once each. */
async function askEarlier(
  userId: string,
  mail: OpenBill,
  since: Date,
  stopped: () => boolean,
): Promise<"busy" | undefined> {
  const earlier = (await earlierBillMails(userId, mail)).slice(0, EARLIER_ASKED);
  for (const row of earlier) {
    // Asked before the job went back to the line, too.
    if (row.told.asked || readToldBill(row, row.told)) continue;
    const answer = await ask(userId, row, since, stopped);
    if (answer === "busy") return "busy";
    if (!answer) return;
  }
}

/** One mail's work. Called again after "busy", it goes on where it stood. */
function handler(
  userId: string,
  mail: Omit<ArrivedMail, "html"> & { offer: ReturnType<typeof readMarkup>["offer"] },
  wanted: { gift: boolean; bill: boolean },
  generation: number,
): () => Promise<"busy" | undefined> {
  const stopped = () => (forgotten.get(userId) ?? 0) !== generation;
  const body = mail.body ?? mail.snippet;
  const since = workStartedAt();
  let answer: ValueAnswer | null = null;

  const step = async (): Promise<"busy" | undefined> => {
    if (!answer) {
      const said = await ask(userId, { ...mail, body }, since, stopped);
      if (said === "busy") return "busy";
      if (!said) return;
      answer = said;
      if (wanted.gift && said.gift !== undefined) {
        const accountId = mail.linkedInboxAccountId;
        const arrived = { ...mail, body, accountId, dmarcPass: true };
        await settleCoupon(userId, mail.id, arrived, said.gift);
      }
    }
    if (!wanted.bill || answer.bill === undefined) return;
    if (answer.bill && (await askEarlier(userId, mail, since, stopped)) === "busy") return "busy";
    if (!stopped()) await settleBill(userId, mail);
  };

  return async () => {
    try {
      return await step();
    } catch (err) {
      logDbFailure("[value-ask] answer not used", err, { ids: { userId, emailId: mail.id } });
      captureDbFailure("[value-ask] answer not used", err, {
        tags: { scope: "value-ask" },
        extra: { userId, emailId: mail.id },
      });
    }
  };
}

/** Tests only: start over, with a stand-in for the model. */
export function resetValueAsks(complete?: Complete, busyRetryMs = BUSY_RETRY_MS): void {
  waiting = [];
  callsToday.clear();
  forgotten.clear();
  failing.clear();
  failingUsers.clear();
  restUntil = 0;
  retryMs = busyRetryMs;
  completeForTests = complete;
}

/** Tests only: resolves once nothing waits and nothing runs. */
export async function valueAsksDone(): Promise<void> {
  while (working || waiting.length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
}
