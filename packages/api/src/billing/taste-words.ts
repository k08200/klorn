/**
 * What to say when a weekly taste of the Free plan is used up: what it was, when it
 * comes back, what Pro does. For answers without a screen of ours (Telegram, an
 * older app); the web and the apps say it themselves, with the exact day.
 */

import type { TasteKind } from "@klorn/contract";
import type { ShippedLanguage } from "../shipped-languages.js";
import { FREE_WEEKLY_TASTES as OF } from "./plan-policy.js";

const WORDS: Record<ShippedLanguage, Record<TasteKind, string>> = {
  en: {
    reply_draft: `You have used this week's ${OF.reply_draft} reply drafts. You get new ones next week. With Pro they are not counted.`,
    question: `You have asked this week's ${OF.question} questions. You can ask again next week. With Pro they are not counted.`,
    from_mail: `You have made this week's ${OF.from_mail} events or tasks from a mail. You can make more next week. With Pro they are not counted.`,
    summary: `You have used this week's ${OF.summary} summaries. You get new ones next week. With Pro they are not counted.`,
    bulk: "You have used this week's big tidy-up. The next one is there next week. With Pro you tidy up on any day.",
  },
  ko: {
    reply_draft: `이번 주 답장 초안 ${OF.reply_draft}개를 모두 쓰셨어요. 다음 주에 다시 채워집니다. Pro에서는 개수를 세지 않아요.`,
    question: `이번 주 질문 ${OF.question}개를 모두 쓰셨어요. 다음 주에 다시 물어보실 수 있어요. Pro에서는 개수를 세지 않아요.`,
    from_mail: `이번 주에 메일로 만들 수 있는 일정과 할 일 ${OF.from_mail}개를 모두 쓰셨어요. 다음 주에 다시 만들 수 있어요. Pro에서는 개수를 세지 않아요.`,
    summary: `이번 주 요약 ${OF.summary}개를 모두 쓰셨어요. 다음 주에 다시 채워집니다. Pro에서는 개수를 세지 않아요.`,
    bulk: "이번 주 한꺼번에 정리하기를 이미 쓰셨어요. 다음 주에 다시 쓸 수 있어요. Pro에서는 언제든 정리할 수 있어요.",
  },
  zh: {
    reply_draft: `本周的 ${OF.reply_draft} 份回复草稿已用完，下周会重新开始。使用 Pro 则不计次数。`,
    question: `本周的 ${OF.question} 个提问已用完，下周可以继续提问。使用 Pro 则不计次数。`,
    from_mail: `本周可从邮件创建的 ${OF.from_mail} 个日程或任务已用完，下周可以继续创建。使用 Pro 则不计次数。`,
    summary: `本周的 ${OF.summary} 份摘要已用完，下周会重新开始。使用 Pro 则不计次数。`,
    bulk: "本周的一次性批量清理已用完，下周可以再次使用。使用 Pro 可随时清理。",
  },
};

export function tasteUsedText(kind: TasteKind, language: ShippedLanguage): string {
  return WORDS[language][kind];
}
