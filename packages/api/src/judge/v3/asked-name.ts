/**
 * Whether the name a mail asks is someone other than the user (policy v3.3's
 * copied-user rule). A wrong "yes" silences an urgent mail, so every doubt is
 * a "no": a team is not a name, and a name that cannot be compared with the
 * user's own is not believed to be somebody else's.
 */

import { normaliseForEvidence } from "./evidence.js";
import { pinyinOf } from "./pinyin.js";

/** Words that address a group, a role or nobody in particular. */
const NOT_A_NAME: ReadonlySet<string> = new Set(
  `team teams all everyone everybody anyone anybody someone somebody whoever folks guys
  you your oncall call support ops staff crew admin admins colleagues colleague group department
  owner engineers recipients
  여러분 모두 전원 전체 담당자 담당 관계자 누구든 누구나 당직자 당직 팀원 팀원들 팀원분들 직원 선생
  大家 各位 所有人 全体 全員 團隊 团队 同事 同事们 同事們 负责人 負責人 值班 值班人员 有人 谁`.split(
    /\s+/,
  ),
);
const GROUP_ENDING_RE = /(?:팀|부서|그룹|团队|團隊|小组|小組|部门|部門)$/;
const HANGUL_RE = /\p{Script=Hangul}/u;
const HAN_RE = /\p{Script=Han}/u;
const HONORIFIC_RE = /(?<=.)(?:님|씨)(?:께서|께)?$/u;
const LATIN_RE = /\p{Script=Latin}/u;

const wordsOf = (s: string): string[] =>
  normaliseForEvidence(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (HANGUL_RE.test(w) ? w.replace(HONORIFIC_RE, "") : w));

/** Consonant classes of the 19 initials and 28 finals of a Hangul syllable, in Unicode order. */
const INITIALS = "k k n t t r m p p s s - j j j k t p -".split(" ");
const FINALS = "- k k k n n n t r k m p r r p r m p p t t n t t k t p t".split(" ");
const SYLLABLE_BASE = 0xac00;
const SYLLABLES = 11172;

function hangulSounds(word: string): string {
  return [...word]
    .map((ch) => {
      const n = (ch.codePointAt(0) ?? 0) - SYLLABLE_BASE;
      return n < 0 || n >= SYLLABLES ? "" : `${INITIALS[Math.floor(n / 588)]}${FINALS[n % 28]}`;
    })
    .join("");
}

/**
 * The consonants a name is heard by, with the spellings of one sound folded:
 * "민수", "minsu" and "Min-soo" all give "mns". Romanised vowels vary too much
 * to compare (지우 is Jiwoo, Jiu, Jiwu).
 */
function sounds(word: string): string {
  const latin = HANGUL_RE.test(word)
    ? hangulSounds(word)
    : word
        .normalize("NFD")
        .replace(/ch/g, "j")
        .replace(/ng/g, "n")
        .replace(/[gcqk]/g, "k")
        .replace(/d/g, "t")
        .replace(/[bfv]/g, "p")
        .replace(/l/g, "r")
        .replace(/z/g, "j");
  return latin.replace(/[^kntrmpsj]/g, "").replace(/(.)\1+/g, "$1");
}

function mayBeSameWord(asked: string, own: string): boolean {
  if (asked === own) return true;
  if (LATIN_RE.test(asked) && LATIN_RE.test(own)) return false;
  // 김민수 and 민수, 陈立 and 立: one script without spaces inside a name.
  const sameScript =
    (HANGUL_RE.test(asked) && HANGUL_RE.test(own)) || (HAN_RE.test(asked) && HAN_RE.test(own));
  if (sameScript) return asked.includes(own) || own.includes(asked);
  // Characters say nothing about how a name is spelled in another script.
  if (HAN_RE.test(asked) || HAN_RE.test(own)) return true;
  const [a, o] = [sounds(asked), sounds(own)];
  if (a === "" || o === "") return true;
  if (a.length === 1 || o.length === 1) return a === o;
  return a.includes(o) || o.includes(a);
}

const DIMINUTIVE_RE = /^[阿小老]/;
const HAN_TITLE_RE = /(?:老师|老師|先生|小姐|女士|经理|經理|总监|總監|总|總|哥|姐)$/;

const syllablesOf = (name: string): string[] => [...name].map((ch) => pinyinOf(ch) ?? "?");

/**
 * "小鹿" is the xiaolu of an address, "罗启明" is qiming.luo and qm.luo. Whole
 * syllables only: a shared first letter ("陈静" and "charlie") says nothing.
 */
function isRomanised(name: string, words: readonly string[]): boolean {
  const bare = name.replace(HAN_TITLE_RE, "");
  const syllables = syllablesOf(bare);
  const [family, ...given] = syllables;
  if (!family) return false;
  const spellings = [syllables.join(""), [...given, family].join("")];
  if (given.length > 1) spellings.push(given.join(""));
  if (DIMINUTIVE_RE.test(bare)) spellings.push(given.join(""));
  // A family name alone is shared by millions: only when the mail uses no more than that.
  if (given.length === 0 && bare !== name) spellings.push(family);
  if (words.some((w) => spellings.includes(w))) return true;
  const initials = given.map((s) => s[0]).join("");
  const rest = [initials, given.join("")].filter(Boolean);
  return words.includes(family) && words.some((w) => rest.includes(w));
}

/** Any syllable, or first letter, in common with the user's own words: possibly the user. */
function couldBeOwn(name: string, ownWords: readonly string[]): boolean {
  const letters = syllablesOf(name.replace(DIMINUTIVE_RE, "")).map((s) => s[0]);
  return isRomanised(name, ownWords) || ownWords.some((w) => letters.includes(w[0]));
}

export function isGroupOrNobody(name: string): boolean {
  const words = wordsOf(name);
  return words.length === 0 || words.some((w) => NOT_A_NAME.has(w) || GROUP_ENDING_RE.test(w));
}

/**
 * True only when `asked` is a person's name and clearly not the user's.
 * `own` is what is known of the user's name, `to` the header of the person the
 * mail was written to: a name found there is that person's in any script.
 */
export function isSomeoneElsesName(
  asked: string,
  own: readonly string[],
  to = "",
  wider = false,
): boolean {
  if (isGroupOrNobody(asked)) return false;
  const askedWords = wordsOf(asked);
  const ownWords = own.flatMap(wordsOf);
  if (askedWords.some((w) => ownWords.includes(w))) return false;
  // Only a name in characters needs the header: any other can be compared.
  if (askedWords.some((w) => HAN_RE.test(w)) && !ownWords.some((w) => HAN_RE.test(w))) {
    const inTo = wordsOf(to).some(
      (t) => HAN_RE.test(t) && askedWords.some((w) => mayBeSameWord(w, t)),
    );
    if (inTo || !wider) return inTo;
    // Policy v3.5: "小鹿" for xiaolu@, unless it could as well be the user's own.
    const names = askedWords.filter((w) => HAN_RE.test(w));
    const addressee = wordsOf(to.replace(/@[^\s>,]*/g, " "));
    return names.some((n) => !couldBeOwn(n, ownWords) && isRomanised(n, addressee));
  }
  return !askedWords.some((w) => ownWords.some((o) => mayBeSameWord(w, o)));
}
