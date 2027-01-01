/**
 * The five lanes are names inside the product. Whoever sees mail by its four states
 * (FOUR_STATES_ENABLED) must not meet one: this goes through every word the web app can
 * show them, in each language. Also the parity of the words that stand in for the old ones.
 */
import { afterEach, describe, expect, it } from "vitest";
import { MAIL_STATES, STATE_NAME_KEY } from "../../../web/src/lib/mail-state";
import {
  setPublicStateWords,
  setUserStateWords,
  stateWords,
} from "../../../web/src/lib/state-words";
import { translateIn, translations } from "../../../web/src/lib/translate";

const LOCALES = ["en", "ko", "zh"] as const;
const LANE_WORDS: Record<(typeof LOCALES)[number], RegExp> = {
  en: /\b(?:PUSH|MEETING|QUEUE|INFO|SILENT)\b|\blanes?\b|\b(?:in|to|under) (?:Queue|Silent|Push|Info)\b|\bfirewall\b/,
  ko: /\b(?:PUSH|MEETING|QUEUE|INFO|SILENT|Push|Queue|Silent)\b|레인|지금 확인|시간 날 때|방화벽/,
  zh: /\b(?:PUSH|MEETING|QUEUE|INFO|SILENT|Push|Queue|Silent)\b|分道|通道|泳道/,
};
/** Where a lane name is right: the rule language is typed with them, and search finds by them. */
const ALLOWED = new Set([
  "rulesDsl.problem.missing-then",
  "rulesDsl.problem.unknown-lane",
  "rulesDsl.problem.retired-lane",
  "rulesDsl.problem.expect.lane",
  "settings.search.keywords.lanes",
]);

afterEach(() => {
  setUserStateWords(null);
  setPublicStateWords(false);
});

/** As the user reads it: what a `{lane}` is filled with is a word of its own. */
const shown = (locale: (typeof LOCALES)[number], key: string) =>
  translateIn(locale, key).replace(/\{\w+\}/g, "");

describe("the words of the four states", () => {
  it.each(LOCALES)("%s: no word the app can show names a lane", (locale) => {
    setUserStateWords(true);
    const named = Object.keys(translations[locale])
      .filter((key) => !ALLOWED.has(key) && LANE_WORDS[locale].test(shown(locale, key)))
      .map((key) => `${key}: ${translateIn(locale, key)}`);
    expect(named).toEqual([]);
  });

  it("stand for a key the app has, in every language, with the same blanks", () => {
    const blanks = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();
    const keys = Object.keys(stateWords.en).sort();
    for (const locale of LOCALES) {
      expect(Object.keys(stateWords[locale]).sort()).toEqual(keys);
      for (const key of keys) {
        expect(translations[locale], key).toHaveProperty([key]);
        expect(blanks(stateWords[locale][key]), `${locale} ${key}`).toEqual(
          blanks(stateWords.en[key]),
        );
      }
    }
  });

  it("are off until the user or everyone has them, and a user's own answer wins", () => {
    const word = () => translateIn("ko", "settings.nav.lanes");
    const old = translations.ko["settings.nav.lanes"];
    expect(word()).toBe(old);
    setPublicStateWords(true);
    expect(word()).toBe("규칙");
    setUserStateWords(false);
    expect(word()).toBe(old);
    setUserStateWords(true);
    expect(word()).toBe("규칙");
  });

  it("name each state the one way", () => {
    const names = (locale: (typeof LOCALES)[number]) =>
      MAIL_STATES.map((state) => translateIn(locale, STATE_NAME_KEY[state]));
    expect(names("ko")).toEqual(["내 일", "기다림", "보기만", "끝"]);
    expect(names("en")).toEqual(["For you", "Waiting", "To read", "Done"]);
    expect(names("zh")).toEqual(["需要我处理", "等待中", "仅供查看", "已完成"]);
  });
});
