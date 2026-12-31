/**
 * The questions the other person asked before a meeting: the sentences of their
 * own mail that end in a question mark, word for word. No model call and
 * nothing written by Klorn, so a mail without a question gives none.
 */

import type { MeetingQuestions } from "@klorn/contract";
import { prisma } from "../db.js";
import { stripQuotedReply } from "../judge/v3/due-refine.js";
import { mailCautionFor } from "../mail/mail-caution.js";
import { senderName } from "../notify/notification-format.js";
import { normalizeAttendeeEmail } from "../pim/coattendance/coattendance-rules.js";
import { cleanText, type PrepMail } from "./meeting-prep-link.js";

export const MAX_QUESTIONS = 3;
const BODY_CAP = 16_000;
/** One line is read this far. */
const LINE_CAP = 2_000;
/**
 * A sentence with its question mark. It starts only where one can start, after
 * the end of another or first in the line: tried at every letter, a long line
 * without a question mark cost its length squared.
 */
const ASKED = /(?<![^.!?。！？])[^.!?。！？]*(?:\.(?=\S)[^.!?。！？]*)*[?？]+/g;
/** "Ok?" says nothing on its own; Korean and Chinese say more in fewer letters. */
const MIN_LETTERS = 5;
/** A link's own "?" is no question. */
const LINK = /(?:https?:\/\/|www\.)\S+/gi;
/** "-- " and what stands under it is the signature. */
const SIGNATURE = /^-- ?$/m;
const BULLET = /^\s*(?:[-*•·]|\(?\d{1,2}[.)])\s+/;
/** Courtesy that wears a question mark. */
const COURTESY =
  /^(?:(?:hi|hello|hey|dear)\b[^,?]{0,40},\s*)?(?:how (?:are|have) you\b.*|how(?:'s| is) (?:it going|everything|your (?:day|week))\b.*|(?:hope|trust) .*|(?:그동안\s*)?(?:잘|건강히)\s*지내[^ ]*\??|안녕하[^ ]*\??|별일\s*없[^ ]*\??|(?:您|你)好吗?？?|最近(?:好|怎么样)吗?？?)$/i;

/** Up to three questions of this mail, in the order they were asked. */
export function questionsIn(body: string): string[] {
  const own = (stripQuotedReply(body.slice(0, BODY_CAP)).split(SIGNATURE, 1)[0] ?? "").replace(
    LINK,
    " ",
  );
  const found = new Set<string>();
  for (const line of own.split(/\r?\n/)) {
    const read = line.slice(0, LINE_CAP);
    if (!/[?？]/.test(read) || /^\s*>/.test(read)) continue;
    for (const sentence of read.replace(BULLET, "").match(ASKED) ?? []) {
      const said = cleanText(sentence);
      if ((said.match(/\p{L}/gu) ?? []).length < MIN_LETTERS || COURTESY.test(said)) continue;
      found.add(said);
      if (found.size === MAX_QUESTIONS) return [...found];
    }
  }
  return [...found];
}

/** The newest mail from one of these addresses that the user has not answered. */
export function newestOpenFrom(
  mail: readonly PrepMail[],
  addresses: readonly string[],
): PrepMail | null {
  return (
    mail.find(
      ({ open, bulk, fromAddress, from }) =>
        open && !bulk && addresses.includes(normalizeAttendeeEmail(fromAddress ?? from) ?? ""),
    ) ?? null
  );
}

/**
 * Their questions, by mail id. A mail that asks nothing is not in it, nor one
 * that calls for a second look (mail-caution.ts): its words are not repeated.
 */
export async function readQuestions(
  userId: string,
  mails: readonly PrepMail[],
): Promise<Map<string, MeetingQuestions>> {
  if (mails.length === 0) return new Map();
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: mails.map(({ id }) => id) } },
    select: { id: true, from: true, subject: true, body: true, receivedAt: true },
  });
  const byId = new Map<string, string>();
  for (const row of rows) {
    if (row.body && !(await mailCautionFor(userId, row))) byId.set(row.id, row.body);
  }
  return new Map(
    mails.flatMap((mail) => {
      const questions = questionsIn(byId.get(mail.id) ?? "");
      if (questions.length === 0) return [];
      return [
        [
          mail.id,
          {
            emailId: mail.id,
            from: cleanText(senderName(mail.from)) || (mail.fromAddress ?? ""),
            receivedAt: mail.receivedAt.toISOString(),
            questions,
          },
        ] as const,
      ];
    }),
  );
}
