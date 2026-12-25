/**
 * Whether the name a mail asks is someone other than the user (policy v3.3's
 * copied-user rule). A wrong "yes" silences an urgent mail, so every doubt is
 * a "no": a team is not a name, and a name that cannot be compared with the
 * user's own is not believed to be somebody else's.
 */

import { normaliseForEvidence } from "./evidence.js";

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

/** First characters of each pinyin initial, in the collation order of the romanised reading. */
const PINYIN_LETTERS = "ABCDEFGHJKLMNOPQRSTWXYZ";
const PINYIN_FIRST = [..."阿八嚓哒妸发旮哈讥咔垃妈拏噢妑七呥扨它穵夕丫帀"];
const pinyinOrder = new Intl.Collator("zh-Hans-CN-u-co-pinyin");
/** Romanisations of one name differ (采潔: Caijie, Tsai-chieh): initials that stand in for each other. */
const INITIAL_CLASS: Readonly<Record<string, string>> = Object.fromEntries(
  ["pb", "td", "kg", "h", "sx", "czjq", "r", "l", "m", "n", "f", "w", "y", "ao", "e"].flatMap(
    (letters) => [...letters].map((letter) => [letter, letters[0]]),
  ),
);
const DIMINUTIVE_RE = /^[阿小老]/;
const HAN_TITLE_RE = /(?:老师|老師|先生|小姐|女士|经理|經理|总监|總監|总|總|哥|姐)$/;

function pinyinInitials(name: string): string {
  return [...name]
    .map((ch) => {
      const passed = PINYIN_FIRST.filter((first) => pinyinOrder.compare(first, ch) <= 0).length;
      return INITIAL_CLASS[(PINYIN_LETTERS[passed - 1] ?? "").toLowerCase()] ?? "";
    })
    .join("");
}

/** The classes of a romanised word's letters that could start a syllable, e.g. "tsaichieh" → c…c…. */
function initialsOfWord(word: string): string {
  return [...word.replace(/ts|tz|ch|zh/g, "c").replace(/sh|hs/g, "s")]
    .map((ch) => INITIAL_CLASS[ch] ?? "")
    .join("");
}

/**
 * "小鹿" reads as the "xiaolu" of an address: the word starts with the first
 * character's initial and holds the others in order. Weak evidence, so it is
 * only used to find the name in the To header, never on its own.
 */
function mayBeRomanised(name: string, word: string): boolean {
  if (!LATIN_RE.test(word) || word.length < 2) return false;
  const letters = initialsOfWord(word);
  const fits = (chars: string) => {
    const initials = pinyinInitials(chars);
    if (initials.length !== [...chars].length || initials === "") return false;
    if (letters[0] !== initials[0]) return false;
    let at = 0;
    for (const initial of initials.slice(1)) {
      at = letters.indexOf(initial, at + 1);
      if (at < 0) return false;
    }
    return true;
  };
  const bare = name.replace(HAN_TITLE_RE, "");
  const given = [...bare].length > 2 ? [...bare].slice(1).join("") : "";
  return [bare, bare.replace(DIMINUTIVE_RE, ""), given].some((n) => n !== "" && fits(n));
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
    const couldBeOwn = names.some((n) =>
      ownWords.some(
        (w) =>
          mayBeRomanised(n, w) ||
          pinyinInitials(n.replace(DIMINUTIVE_RE, "")).includes(initialsOfWord(w)[0] ?? "?"),
      ),
    );
    return !couldBeOwn && names.some((n) => addressee.some((w) => mayBeRomanised(n, w)));
  }
  return !askedWords.some((w) => ownWords.some((o) => mayBeSameWord(w, o)));
}
