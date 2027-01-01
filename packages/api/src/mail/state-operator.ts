/**
 * `state:` in a mail search (FOUR_STATES_ENABLED): the four states by the words people see,
 * in each language, and by their short names. `lane:` takes the same words, and keeps its own.
 */

import type { MailState } from "@klorn/contract";

export const STATE_OPERATORS: ReadonlySet<string> = new Set(["state", "상태", "状态", "狀態"]);

const WORDS: Record<MailState, readonly string[]> = {
  mine: ["mine", "for you", "내 일", "需要我处理", "需要我處理"],
  waiting: ["waiting", "기다림", "等待中"],
  see: ["see", "to read", "보기만", "仅供查看", "僅供查看"],
  done: ["done", "끝", "已完成"],
};

/** Spaces make no difference: state:내일 is what people type. */
const plain = (word: string): string =>
  word
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

const STATES: ReadonlyMap<string, MailState> = new Map(
  (Object.keys(WORDS) as MailState[]).flatMap((state) =>
    WORDS[state].map((word) => [plain(word), state] as const),
  ),
);

export const stateOfWord = (word: string): MailState | undefined => STATES.get(plain(word));
