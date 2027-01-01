/**
 * A mail of the user's own in an open matter: what it answered, gave up and left open. The
 * rules (matters.ts) have placed it at once; this reading, one call, corrects them. The text
 * is in memory only, so after a restart or a failed call the place the rules gave stands.
 */

import type { MailState } from "@klorn/contract";
import { type MailMatter, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { getUserTimeZone } from "../user-timezone.js";
import { ownInputFor, readMail, standsOf, textOf } from "./intake.js";
import { isUrgent, readOwnWords } from "./own-words.js";
import { afterOwnReading, type PointsAnswer } from "./points.js";
import type { OwnInput } from "./prompt.js";
import { answerDue } from "./working-days.js";

export interface OwnJob {
  userId: string;
  matterId: string;
  mail: { sentAt: Date; text: string; to: string; subject: string };
  /** The matter before this mail; null for a mail that opened it. */
  before: MailMatter | null;
}

/** An older mail the Sent folder brings in late says nothing about today. */
const MAX_AGE_MS = 3 * 86_400_000;
export const isFresh = ({ mail }: OwnJob): boolean =>
  Date.now() - mail.sentAt.getTime() < MAX_AGE_MS;

export async function readOwn(
  { userId, matterId, mail, before }: OwnJob,
  ask: (input: OwnInput) => Promise<PointsAnswer | null>,
): Promise<void> {
  const ruled = await prisma.mailMatter.findFirst({ where: { id: matterId, userId } });
  // A newer mail came, or the user moved it: this one is not the last word.
  if (!ruled || ruled.pending || ruled.reason === "caution") return;
  if (before && ruled.lastEmailId !== before.lastEmailId) return;
  if (ruled.source === "user" && ruled.updatedAt > mail.sentAt) return;
  const answer = await ask(await ownInputFor(userId, ruled, mail, standsOf(before, ruled)));
  if (!answer) return;
  const [timeZone, last] = await Promise.all([
    getUserTimeZone(userId),
    before ? readMail(userId, before.lastEmailId) : null,
  ]);
  const state = afterOwnReading(answer, {
    text: mail.text,
    words: readOwnWords(mail.text, mail.sentAt, timeZone),
    before: {
      state: (before?.state ?? "new") as MailState | "new",
      reason: before?.reason ?? "new",
    },
    lastMail: last ? `${last.subject}\n${textOf(last)}` : "",
  });
  await prisma.mailMatter.updateMany({
    where: {
      id: matterId,
      userId,
      lastEmailId: ruled.lastEmailId,
      state: ruled.state,
      reason: ruled.reason,
      sentAt: ruled.sentAt,
      pending: false,
      undoToken: null,
    },
    data: {
      // What the user gave up waiting for is not open when the matter wakes again.
      open:
        answer.open.length && state !== "done"
          ? (answer.open as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      ...(state && state !== ruled.state ? placed(state, mail, timeZone) : {}),
    },
  });
}

const REASON = { mine: "s5", waiting: "sent", done: "answered", see: "answered" } as const;

function placed(state: MailState, { sentAt, text }: OwnJob["mail"], timeZone: string) {
  return {
    state,
    reason: REASON[state],
    source: "reply",
    quote: null,
    ...(state === "mine" ? {} : { dueAt: null }),
    sentAt,
    comesBackAt:
      state === "waiting"
        ? answerDue(sentAt, timeZone, { ring: isUrgent(text), dueAt: null })
        : null,
  };
}
