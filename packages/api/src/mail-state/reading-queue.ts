/**
 * When the model is asked what a mail means (prompt.ts): one mail at a time for the whole
 * process, after sorting, and never in line with it. What waits is marked on its matter
 * (`pending`), so a restart loses nothing: the sweep picks it up again.
 *
 *  - the day's allowance is used up: it goes on waiting, and is shown as not read yet;
 *  - a failed or useless answer: tried again at a later sweep, and after MAX_TRIES the matter
 *    is the owner's to look at, never `see` and never `done`;
 *  - a wipe or a deleted account: nothing more is asked or written for the user.
 */

import type { MailMatter } from "@prisma/client";
import { checkCostGate } from "../billing/cost-guard.js";
import { getUserUsage } from "../billing/quota-limiter.js";
import { fourStatesLive, fourStatesOpenTo, JUDGE_BUDGET_RESERVE_CENTS } from "../config.js";
import { prisma } from "../db.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import type { Complete } from "../mail/quote-request-model-read.js";
import { isSuspectedFraud } from "../mail/suspected-fraud.js";
import { accountAllowsWork } from "../privacy/account-write-check.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { checkFinished, type Finding } from "./finished.js";
import {
  readMail,
  type StateMail,
  senderCheckOf,
  settleMatter,
  stateInputFor,
  textOf,
  wholeInputFor,
} from "./intake.js";
import { beforeOf } from "./matters.js";
import { isFresh, type OwnJob, readOwn } from "./own-reading.js";
import type { Point } from "./points.js";
import { parseStateAnswer, stateRequest } from "./prompt.js";
import { type SettleContext, settleAnswer } from "./settle.js";
import { needsFloor, readingMode } from "./whole.js";
import { comesBack, readWhole, throughFloor } from "./whole-reading.js";

export const MAX_TRIES = 3;
const MAX_WAITING = 200;
const ANSWER_MS = 30_000;
export const READING_SWEEP_MS = 5 * 60_000;
const SWEEP_AFTER_MS = 2 * 60_000;
const SWEEP_MAX_AGE_MS = 30 * 86_400_000;
const SWEEP_TAKE = 50;

interface Job {
  userId: string;
  matterId: string;
  since: Date;
}

type Waiting = Job | { own: OwnJob; userId: string; matterId: string };

let waiting: Waiting[] = [];
let working = false;
let completeForTests: Complete | undefined;

/** What waits for the user is dropped; the rows themselves go with the wipe. */
export function forgetReadings(userId: string): void {
  waiting = waiting.filter((job) => job.userId !== userId);
}

export function queueReading(userId: string, matterId: string, since = new Date()): void {
  const queued = waiting.some((job) => !("own" in job) && job.matterId === matterId);
  if (waiting.length >= MAX_WAITING || queued) return;
  waiting.push({ userId, matterId, since });
  void work();
}

/** A mail of the user's own, already placed by the rules (own-reading.ts). */
export function queueOwnMail(own: OwnJob): void {
  if (waiting.length >= MAX_WAITING || !isFresh(own)) return;
  waiting.push({ own, userId: own.userId, matterId: own.matterId });
  void work();
}

async function work(): Promise<void> {
  if (working) return;
  working = true;
  try {
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      if (!mayStartBackgroundWork()) return;
      await track("mail-state", "own" in job ? readOwnOne(job.own) : readOne(job));
    }
  } finally {
    working = false;
  }
}

/** Sorting keeps its share of the day, as for the value question (value-ask-queue.ts). */
async function leavesRoomForSorting(userId: string): Promise<boolean> {
  if (JUDGE_BUDGET_RESERVE_CENTS > 0) return true;
  const { backgroundDailyUsed, backgroundDailyCap } = getUserUsage(userId);
  if (backgroundDailyUsed >= (backgroundDailyCap * 3) / 4) return false;
  const { allowed, usedCents, capCents } = await checkCostGate(userId);
  return allowed && (capCents <= 0 || usedCents < (capCents * 3) / 4);
}

const ALLOWANCE_SPENT = new Set([
  "UserRateLimitedError",
  "DailyCostCapExceededError",
  "PacerBusyError",
]);

async function readOne({ userId, matterId, since }: Job): Promise<void> {
  try {
    if (!fourStatesOpenTo(userId) || !(await accountAllowsWork(userId, since))) return;
    const matter = await prisma.mailMatter.findFirst({
      where: { id: matterId, userId, pending: true },
    });
    const mail = matter && (await readMail(userId, matter.lastEmailId));
    if (!matter || !mail) return;
    const { before: standing, outsider } = beforeOf(matter);
    const context = {
      senderCheck: senderCheckOf(mail),
      suspicious: await isSuspectedFraud(userId, mail),
      before: standing?.state ?? null,
    };
    if (context.senderCheck === "fail" || context.suspicious) {
      await settleMatter(userId, matterId, mail, settleAnswer(null, context), "rule");
      return;
    }
    if (!(await leavesRoomForSorting(userId))) return await backInLine(userId, matterId);
    const read =
      readingMode() === "whole"
        ? () => wholeFinding(userId, matter, mail, context)
        : () => tableFinding(userId, matter, mail, context, outsider);
    let found: Found | null;
    try {
      found = await read();
    } catch (err) {
      // Nothing was sent and nothing is wrong: it waits for the next sweep.
      if (err instanceof Error && ALLOWANCE_SPENT.has(err.name)) {
        return await backInLine(userId, matterId);
      }
      // Class and status only: no mail, no address.
      logLlmFailure("[MAIL-STATE] not answered", err);
      await failed(userId, matterId, mail);
      return;
    }
    if (!found) {
      await failed(userId, matterId, mail);
      return;
    }
    if (!(await accountAllowsWork(userId, since))) return;
    const { finding, open, read: dated } = found;
    await settleMatter(userId, matterId, mail, finding, "model", open, dated);
  } catch (err) {
    logDbFailure("[MAIL-STATE] mail not read", err, { ids: { userId, matterId } });
    captureDbFailure("[MAIL-STATE] mail not read", err, {
      tags: { scope: "mail-state.read" },
      extra: { userId, matterId },
    });
  }
}

interface Found {
  finding: Finding;
  open: readonly Point[] | null;
  read?: { quote: string | null; dueAt: Date | null; comesBackAt: Date | null };
}
type Asked = [userId: string, matter: MailMatter, mail: StateMail, context: SettleContext];

/** By the table of situations and the rules after it. null: no answer that can be used. */
async function tableFinding(
  ...[userId, matter, mail, context, outsider]: [...Asked, boolean]
): Promise<Found | null> {
  const input = await stateInputFor(userId, matter, mail);
  const answer = parseStateAnswer(await answerTo(userId, stateRequest(input)));
  if (!answer) return null;
  const settled = settleAnswer(answer, { ...context, automatic: input.automatic });
  const finding = checkFinished(settled, {
    before: beforeOf(matter).before,
    subject: mail.subject,
    body: textOf(mail),
    at: mail.receivedAt,
    timeZone: input.timeZone,
    outsider,
    points: answer.points,
  });
  const open = answer.points?.open ?? null;
  if (readingMode() !== "floor" || finding.keeps || !needsFloor(finding)) return { finding, open };
  const whole = await wholeInputFor(userId, matter, mail);
  const first = { ...finding, open: [], quote: null, day: null, promised: false };
  const checked = await throughFloor(first, whole, (request) => answerTo(userId, request));
  if (checked === first) return { finding, open };
  return { finding: stateOf(checked), open: checked.open };
}

/** By one reading of the whole conversation (whole.ts). */
async function wholeFinding(...[userId, matter, mail, context]: Asked): Promise<Found | null> {
  const input = await wholeInputFor(userId, matter, mail);
  const verdict = await readWhole(input, (request) => answerTo(userId, request));
  if (!verdict) return null;
  if (verdict.reason === "caution") {
    return { finding: settleAnswer(null, { ...context, suspicious: true }), open: null };
  }
  const waited = beforeOf(matter).before?.comesBackAt;
  return {
    finding: stateOf(verdict),
    open: verdict.open,
    read: {
      quote: verdict.quote,
      dueAt: verdict.state === "mine" ? verdict.day : null,
      comesBackAt: comesBack(verdict, input, waited ? new Date(waited) : null),
    },
  };
}

const stateOf = ({ state, reason, ring }: Finding): Finding => ({ state, reason, ring });

/** One try: whatever goes wrong, the place the rules gave stands. */
async function readOwnOne(job: OwnJob): Promise<void> {
  const { userId, matterId } = job;
  try {
    if (!fourStatesOpenTo(userId) || !(await accountAllowsWork(userId, new Date()))) return;
    if (!(await leavesRoomForSorting(userId))) return;
    await readOwn(job, (request) => answerTo(userId, request));
  } catch (err) {
    if (err instanceof Error && ALLOWANCE_SPENT.has(err.name)) return;
    logLlmFailure("[MAIL-STATE] own mail not read", err);
    captureDbFailure("[MAIL-STATE] own mail not read", err, {
      tags: { scope: "mail-state.own" },
      extra: { userId, matterId },
    });
  }
}

async function answerTo(userId: string, request: Parameters<Complete>[0]): Promise<string> {
  const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
  const complete =
    completeForTests ??
    ((await import("../llm/openai.js")).createCompletion as unknown as Complete);
  const response = await complete(request, {
    userId,
    credentials: await getUserLlmCredentials(userId),
    priority: "background",
    request: { maxRetries: 1, signal: AbortSignal.timeout(ANSWER_MS) },
  });
  return response.choices[0]?.message?.content ?? "";
}

/** Behind what other users have waiting, until a later sweep. */
async function backInLine(userId: string, matterId: string): Promise<void> {
  await prisma.mailMatter.updateMany({
    where: { id: matterId, userId, pending: true },
    data: { updatedAt: new Date() },
  });
}

/** After the last try the mail is the owner's to look at. */
async function failed(
  userId: string,
  matterId: string,
  mail: NonNullable<Awaited<ReturnType<typeof readMail>>>,
): Promise<void> {
  const { tries } = await prisma.mailMatter.update({
    where: { id: matterId, userId },
    data: { tries: { increment: 1 } },
    select: { tries: true },
  });
  if (tries < MAX_TRIES) return;
  const unread = { state: "mine" as const, reason: "unread", ring: false };
  await settleMatter(userId, matterId, mail, unread, "rule");
}

/** Mail that still has to be read, after a restart, a failed call or a spent allowance. */
export async function sweepReadings(now = new Date()): Promise<number> {
  if (!fourStatesLive()) return 0;
  try {
    const left = await prisma.mailMatter.findMany({
      where: {
        pending: true,
        updatedAt: { lt: new Date(now.getTime() - SWEEP_AFTER_MS) },
        lastMailAt: { gt: new Date(now.getTime() - SWEEP_MAX_AGE_MS) },
      },
      // The ones tried least come first, so that one user's do not hold up the others.
      orderBy: [{ tries: "asc" }, { updatedAt: "asc" }],
      take: SWEEP_TAKE,
      select: { id: true, userId: true },
    });
    const open = left.filter(({ userId }) => fourStatesOpenTo(userId));
    for (const { id, userId } of open) queueReading(userId, id, now);
    return open.length;
  } catch (err) {
    logDbFailure("[MAIL-STATE] sweep failed", err);
    captureDbFailure("[MAIL-STATE] sweep failed", err, { tags: { scope: "mail-state.sweep" } });
    return 0;
  }
}

/** Tests only: start over, with a stand-in for the model. */
export function resetReadings(complete?: Complete): void {
  waiting = [];
  completeForTests = complete;
}

/** Tests only: resolves once nothing waits and nothing runs. */
export async function readingsDone(): Promise<void> {
  while (working || waiting.length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
}
