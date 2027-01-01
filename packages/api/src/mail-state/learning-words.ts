/** What a person reads of the learning: why a mail is where it is, the question, the answer. */

import type { MailState } from "@klorn/contract";
import { toShippedLanguage } from "../shipped-languages.js";
import { type Level, parseLearnedReason, type Sign } from "./learning.js";

type Words = Readonly<Record<"ko" | "en" | "zh", string>>;

const FROM: Readonly<Record<Level, Words>> = {
  address: { ko: "이 보낸 사람의", en: "from this sender", zh: "这位发件人的" },
  company: { ko: "이 회사의", en: "from this company", zh: "这家公司的" },
  everybody: { ko: "비슷한", en: "like this one", zh: "类似的" },
};
/** With the sign, or without it: both are said of a mail only after the moves went both ways. */
const SIGN: Readonly<Record<Sign, Words>> = {
  asks: { ko: "부탁이 있는지", en: "whether it asks something", zh: "是否有请求" },
  money: { ko: "금액이 있는지", en: "whether it names an amount", zh: "是否提到金额" },
  day: { ko: "날짜가 있는지", en: "whether it names a day", zh: "是否提到日期" },
  knows: { ko: "연락하던 사람인지", en: "whether you write to them", zh: "是否是你联系过的人" },
};

/** null for a reason that was not learned. */
export function learnedLine(reason: string, language?: string | null): string | null {
  const learned = parseLearnedReason(reason);
  if (!learned) return null;
  const lang = toShippedLanguage(language);
  const from = FROM[learned.level][lang];
  const sign = learned.sign && SIGN[learned.sign][lang];
  return {
    ko: `전에 ${from} 메일을 옮긴 대로 뒀어요${sign ? `. ${sign}도 봤어요` : ""}`,
    en: `Placed as you moved mail ${from} before${sign ? `, and by ${sign}` : ""}`,
    zh: `按你之前移动${from}邮件的方式放在这里${sign ? `，也看了${sign}` : ""}`,
  }[lang];
}

export interface MailQuestion {
  text: string;
  answers: Array<{ label: string; state: Exclude<MailState, "waiting"> }>;
}

/** Asked of a mail that could not be decided; the answer is a move like any other. */
export function questionFor(who: string, language?: string | null): MailQuestion {
  const [text, mine, see, done] = {
    ko: [
      `${who}에서 온 메일, 직접 하실 일인가요?`,
      "제가 할게요",
      "보기만 할게요",
      "끝난 일이에요",
    ],
    en: [`A mail from ${who}: is this for you to do?`, "Yes, mine", "Just to read", "It is done"],
    zh: [`${who} 发来的邮件，需要你来处理吗？`, "我来处理", "看看就好", "已经完成"],
  }[toShippedLanguage(language)] as [string, string, string, string];
  return {
    text,
    answers: [
      { label: mine, state: "mine" },
      { label: see, state: "see" },
      { label: done, state: "done" },
    ],
  };
}
