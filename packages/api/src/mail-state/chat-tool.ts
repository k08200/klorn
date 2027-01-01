/**
 * What the assistant knows of the four states (FOUR_STATES_ENABLED): one tool that reads the
 * same lists and numbers as the screens, and the words for them. It reads only; a matter is
 * moved by the user, in Mail.
 */

import type { MailStateView } from "@klorn/contract";
import { fourStatesOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { getUserNotificationLanguage } from "../notify/notification-strings.js";
import { wrapUntrusted } from "../untrusted.js";
import { countMatters, pageMatters, stateInfoFor } from "./read.js";
import { sentOnly } from "./sent-only.js";

export const LIST_MATTERS = "list_matters";

const VIEWS = ["mine", "waiting", "see", "done", "later", "unsorted"] as const;
const DEFAULT_ROWS = 10;
const MOST_ROWS = 20;
const EVERY_ACCOUNT = { kind: "all" } as const;

const TOOL = {
  type: "function" as const,
  function: {
    name: LIST_MATTERS,
    description:
      "The user's mail by whose move it is, one row per matter with the reason, and how many " +
      "matters stand in each state. Use it for 'what do I have to do', 'who do I wait for', " +
      "'did I miss anything'.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["state"],
      properties: {
        state: { type: "string", enum: [...VIEWS] },
        max_results: { type: "integer", minimum: 1, maximum: MOST_ROWS },
      },
    },
  },
};

export const CHAT_STATES_PROMPT = `## The four states of mail
The user sees every mail in one of four states, and you use only these words for them:
- mine: "For you" / 내 일 / 需要我处理 (the user answers, decides, pays or does it)
- waiting: "Waiting" / 기다림 / 等待中 (the user did their part and waits for the other side)
- see: "To read" / 보기만 / 仅供查看 (nothing to do)
- done: "Done" / 끝 / 已完成
Beside them: later (put off by the user) and unsorted (Klorn has not read it yet; say so, never guess its state).
- list_matters gives them with their numbers. Say its numbers as they are: they are the numbers on the user's screen.
- Never say PUSH, MEETING, QUEUE, INFO, SILENT or "lane": the user does not see those. Where a tool takes lanes, choose them yourself and describe the result in the four words.
- You cannot move a mail to another state; the user does that in Mail.`;

/** Empty while FOUR_STATES_ENABLED is closed to the user. */
export function chatStateTools(userId: string): (typeof TOOL)[] {
  return fourStatesOpenTo(userId) ? [TOOL] : [];
}

export async function runListMatters(
  userId: string,
  args: Record<string, unknown>,
): Promise<string> {
  const view = VIEWS.find((state) => state === args.state);
  if (!view) return JSON.stringify({ error: `state must be one of ${VIEWS.join(", ")}.` });
  const asked = Number(args.max_results);
  const take = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), MOST_ROWS) : DEFAULT_ROWS;
  const query = { userId, view: view as MailStateView, scope: EVERY_ACCOUNT };
  const [counts, page, language] = await Promise.all([
    countMatters(userId, EVERY_ACCOUNT),
    pageMatters({ ...query, skip: 0, take }),
    getUserNotificationLanguage(userId),
  ]);
  const mails = await prisma.emailMessage.findMany({
    where: { userId, id: { in: page.ids } },
    select: {
      id: true,
      threadId: true,
      linkedInboxAccountId: true,
      from: true,
      subject: true,
      receivedAt: true,
    },
  });
  const states = await stateInfoFor(userId, mails, language);
  const unanswered = await sentOnly(userId, query.view, EVERY_ACCOUNT, language);
  const byId = new Map(mails.map((mail) => [mail.id, mail]));
  const emails = page.ids.flatMap((id) => {
    const mail = byId.get(id);
    const info = states.get(id);
    if (!mail || !info) return [];
    return [
      {
        id,
        from: wrapUntrusted(mail.from, "email:from"),
        subject: wrapUntrusted(mail.subject, "email:subject"),
        received: mail.receivedAt.toISOString(),
        why: info.why,
        ...(info.dueAt ? { due: info.dueAt, due_hour_known: info.dueTimeKnown !== false } : {}),
        ...(info.caution
          ? { caution: "the sender could not be verified or looks like fraud" }
          : {}),
      },
    ];
  });
  return JSON.stringify({
    state: view,
    total: page.total + unanswered.length,
    counts,
    emails,
    ...(unanswered.length > 0
      ? {
          written_by_user_and_unanswered: unanswered.slice(0, take).map((mail) => ({
            to: wrapUntrusted(mail.to, "email:to"),
            subject: wrapUntrusted(mail.subject, "email:subject"),
            sent: mail.sentAt,
            why: mail.mailState.why,
          })),
        }
      : {}),
  });
}
