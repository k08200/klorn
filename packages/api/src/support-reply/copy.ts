/**
 * What the owner reads in the bell. The sentences of a mail that is held or waits for a look
 * come from the benchmark (reply-plan.ts noticeFor, sentNotice); here are only the titles and the
 * two notices the benchmark has no words for: ready though it had passed, and not confirmed.
 */

import { extractEmailAddress } from "../mail/email-address.js";
import type { ReplyLanguage } from "./rules.js";

interface Copy {
  /** With the state the matter is in now, by the name it has in Klorn. */
  sentTitle: Record<"done" | "waiting", string>;
  readyTitle: string;
  /** It had passed every check, and is not sent alone (switch, consent, limits). */
  ready: (who: string) => string;
  heldTitle: string;
  unconfirmedTitle: string;
  unconfirmed: (who: string) => string;
}

export const COPY: Record<ReplyLanguage, Copy> = {
  ko: {
    sentTitle: { done: "답했어요 · 끝", waiting: "답했어요 · 기다림" },
    readyTitle: "이렇게 보낼까요?",
    ready: (who) =>
      `${who}에서 온 메일에 답장을 써 두었습니다. 이렇게 보낼까요? 고친 뒤에 보내실 수도 있습니다.`,
    heldTitle: "AI가 답하지 않은 메일이 있습니다",
    unconfirmedTitle: "답장이 나갔는지 확인하지 못했습니다",
    unconfirmed: (who) =>
      `${who}에 보낸 답장이 나갔는지 확인하지 못했습니다. 다시 답하기 전에 보낸편지함을 확인해 주세요.`,
  },
  en: {
    sentTitle: { done: "Answered · Done", waiting: "Answered · Waiting" },
    readyTitle: "Send it like this?",
    ready: (who) =>
      `A reply to ${who} is written. Shall it go like this? You can also edit it first.`,
    heldTitle: "The AI has not answered a mail",
    unconfirmedTitle: "It is not known whether the reply went out",
    unconfirmed: (who) =>
      `It could not be confirmed that the reply to ${who} went out. Please check your Sent folder before you answer again.`,
  },
  zh: {
    sentTitle: { done: "已回复 · 完成", waiting: "已回复 · 等待中" },
    readyTitle: "这样发送可以吗？",
    ready: (who) => `给${who}的回复已经写好了。这样发送可以吗？也可以先修改再发送。`,
    heldTitle: "有一封邮件 AI 没有回复",
    unconfirmedTitle: "无法确认回复是否已发出",
    unconfirmed: (who) => `无法确认给${who}的回复是否已发出。再次回复前，请先查看已发送邮件。`,
  },
};

/** The name the desk writes under, as in the notices of the benchmark. */
export function deskName(from: string): string {
  const name = from
    .slice(0, 200)
    .replace(/\s*<.*/, "")
    .replace(/^["']+|["']+$/g, "")
    .trim();
  return name || extractEmailAddress(from);
}
