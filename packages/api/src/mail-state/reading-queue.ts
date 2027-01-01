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
import { checkFinished } from "./finished.js";
import { readMail, senderCheckOf, settleMatter, stateInputFor, textOf } from "./intake.js";
import { beforeOf } from "./matters.js";
import { isFresh, type OwnJob, readOwn } from "./own-reading.js";
import { ownRequest, parseOwnAnswer, parseStateAnswer, stateRequest } from "./prompt.js";
import { settleAnswer } from "./settle.js";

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
    const input = await stateInputFor(userId, matter, mail);
    let content: string;
    try {
      content = await answerTo(userId, stateRequest(input));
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
    const answer = parseStateAnswer(content);
    if (!answer) {
      await failed(userId, matterId, mail);
      return;
    }
    if (!(await accountAllowsWork(userId, since))) return;
    const settled = settleAnswer(answer, { ...context, automatic: input.automatic });
    const finding = checkFinished(settled, {
      before: standing,
      subject: mail.subject,
      body: textOf(mail),
      at: mail.receivedAt,
      timeZone: input.timeZone,
      outsider,
      points: answer.points,
    });
    await settleMatter(userId, matterId, mail, finding, "model", answer.points?.open ?? null);
  } catch (err) {
    logDbFailure("[MAIL-STATE] mail not read", err, { ids: { userId, matterId } });
    captureDbFailure("[MAIL-STATE] mail not read", err, {
      tags: { scope: "mail-state.read" },
      extra: { userId, matterId },
    });
  }
}

/** One try: whatever goes wrong, the place the rules gave stands. */
async function readOwnOne(job: OwnJob): Promise<void> {
  const { userId, matterId } = job;
  try {
    if (!fourStatesOpenTo(userId) || !(await accountAllowsWork(userId, new Date()))) return;
    if (!(await leavesRoomForSorting(userId))) return;
    await readOwn(job, async (input) => parseOwnAnswer(await answerTo(userId, ownRequest(input))));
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
