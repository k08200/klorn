/**
 * What the words of a mail leave open, read by rules: a promise, a question or a request, a
 * bare "yes, fine". Of the user's own mail it says whose move comes next; of an incoming one
 * whether it really ends its matter (finished.ts). The words are read once and only the
 * sentence of a promise is kept. Promises are found as the Commitment ledger finds them.
 */

import { findDuePhrases, pickDueAt } from "../pim/commitment-due.js";
import { ownReplyText, promiseCandidates } from "../pim/reply-promise.js";

export type OwnWords =
  | { kind: "promise"; quote: string; dueAt: Date | null }
  | { kind: "asks"; dueAt: Date | null }
  | { kind: "confirms" }
  /** It tells the other side something, and leaves nothing open that rules can see. */
  | { kind: "tells" };

const ASKS =
  /[?？]|주세요|주십시오|주시오|[가-힣]\s?줘요|주시(?:겠|면|기)|주실\s?수|부탁|궁금|여쭙|바랍니다|바라요|[가-힣]\s?줘(?![가-힣])|[가-힣]\s?주라(?![가-힣])|줄래|\b(?:please|(?:could|can|would|will) you|let me know|tell me|send me|get back to me|i(?:'|’)?d like to (?:know|ask))\b|请|請|麻烦|麻煩|能否|盼复|盼覆|[吗嗎]|告诉我|告訴我/iu;
/** Said in every mail, and nothing is asked by it. */
const COURTESY =
  /[添给給][^。！？\n]{0,10}麻[烦煩]|잘\s?부탁[^.!?\n]*|[^.!?\n]{0,40}(?:궁금|문의|필요|도움|불편)[^.!?\n]{0,20}(?:으시면|하시면|시면)[^.!?\n]*|(?:조심히|편하게|편히|즐거운|좋은|행복한|따뜻한)[^.!?\n]{0,30}(?:주세요|바랍니다|되세요)|(?:답장|회신|답변)[^.!?\n]{0,12}(?:않으셔도|안 하셔도|하지 마|필요 없)[^.!?\n]*|\b(?:please )?(?:let (?:me|us) know|contact (?:me|us)|reach out|get in touch|reply|write)\b[^.!?\n]{0,20}\bif (?:you|there|anything)\b[^.!?\n]*|\bif you (?:have|need) any\b[^.!?\n]*|\bplease (?:disregard|ignore|do not (?:reply|respond)|don(?:'|’)?t (?:reply|hesitate)|feel free|find (?:attached|enclosed))\b[^.!?\n]*|(?:如有|若有|有任何)[^。！？\n]*|请多(?:多)?(?:关照|指教)|請多(?:多)?(?:關照|指教)|[请請]勿[^。！？\n]*|[请請](?:见谅|見諒|谅解|諒解|放心)|양해[^.!?\n]*(?:부탁|바랍니다|주세요|주시)[^.!?\n]*|\bplease (?:accept (?:my|our) apolog|understand|excuse)[^.!?\n]*/giu;
/** Something handed over or done for the other side: more endings than the ledger's own. */
const WILL_DO =
  /(?:드리겠습니다|보내겠습니다|(?:드릴|줄|보낼|올릴|부칠|넣을|돌려놓을|알아볼|확인해\s?볼|찾아볼|물어볼)[게께]|(?:제출|송금|입금|처리|정리|작성|검토|완료|발송|전달|공유|반납|환불|확인|준비|연락)(?:하겠습니다|할[게께]))|[我][^。！？!?\n]{0,24}?(?:会|會|将|將)[^。！？!?\n]{0,24}(?:发|發|寄|给|給|交给|交給|提供|回复|回覆|付)|[我](?:今天|明天|这周|這週|下周|下週)[^。！？!?\n]{0,40}(?:发|發|寄|给|給|交|提供|回复|回覆|完成|付)/u;
/** Said of a day ahead, a promise without "will": "you have it on Monday", "周日发你". */
const HANDS_OVER =
  /(?:发|發|寄|俾|畀|给|給|交|传|傳)(?:返|俾|畀|给|給)?[你您]|\byou (?:have|get) it\b|\bI (?:send|make|bring|write|mail|call)\b/iu;
/** Said like a promise, and nothing is owed: thanks, a choice made, being there. */
const NOTHING_OWED =
  /감사\s?드리|인사\s?드리|(?:으로|로)\s?(?:하겠습니다|할게요)|참석|방문|기다리|맞이|모시|뵙|찾아가|\bI(?:'|’)?(?:ll| will) (?:be (?:there|waiting)|see you|wait|take|go with|attend|come|join)\b/iu;
const YES =
  /^(?:(?:네|예|넵|좋습니다|좋아요|괜찮습니다|알겠습니다|확인했습니다|확인하였습니다|감사합니다|고맙습니다)(?![가-힣])|(?:yes|yep|ok|okay|sure|confirmed|got it|noted|thanks|thank you|sounds good|perfect|great|see you)\b|好的|好[，,。！!]|收到|谢谢|謝謝|没问题|沒問題|可以|知道了)/iu;
const BUT = /하지만|그런데|다만|\b(?:but|however|except|although)\b|不过|不過|但/iu;

/** Not settled by the writer's own word: not decided, not known, or something still expected. */
const HOLDS =
  /아직|나중에|모르겠|몰라|글쎄|고민|생각해\s?보|기다리(?:겠|고|는)|못\s?(?:정|했|찾|받|구|붙|보냈|보내|올렸|넣)|필요(?:합니다|해요?|한데)|\b(?:not (?:yet|sure|decided)|(?:i|we)(?:(?:'|’)ve not| have not| haven(?:'|’)?t)|ha(?:ve|s)(?:n(?:'|’)?t| not) (?:yet|been|come|arrived|received|got|heard|answered|replied|sent|decided)|don(?:'|’)?t know|could(?:n(?:'|’)?t| not) (?:attach|send|find|get|reach)|later|unsure|(?:i(?:'|’)m|am|still) waiting|i(?:'|’)?ll wait|(?:i|we) (?:still |also )?need|looking forward to (?:your|hear)|hope to hear)\b|还没|還沒|尚未|还不|還不|不确定|不確定|[等候](?:你|您)的?(?:回|消息)|期待(?:您|你)的?(?:回|答)/iu;

export const holdsIn = (text: string): boolean => HOLDS.test(plainWords(text));

/** The writer wants no word back: whatever is left open, they do not wait for it. */
const NO_ANSWER =
  /\bno (?:answer|reply|response|need to (?:answer|reply|respond))\b|\b(?:don(?:'|’)?t|do not) (?:need|have) to (?:answer|reply|respond)\b|(?:답장|회신|답변)[^.!?\n]{0,8}(?:않으셔도|안\s?하셔도|안\s?주셔도|필요\s?없)|(?:不用|不必|无需|無需|毋须|毋須)(?:再)?(?:回|答)/iu;
export const freesThem = (text: string): boolean => NO_ANSWER.test(ownReplyText(text) ?? "");

const MOST_BARE = 160;

/** Without what was quoted below it and without the courtesies. */
export const plainWords = (text: string): string =>
  (ownReplyText(text) ?? "").replace(COURTESY, " ").trim();

export const asksSomething = (words: string): boolean => ASKS.test(words);

export const sentencesOf = (words: string): string[] =>
  words
    .split(/(?<=[.!?。！？])\s+|(?<=[。！？])|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

/** A day without its year that is further off is one that has passed ("on 5 October you wrote"). */
const FAR_MS = 200 * 86_400_000;

/** The day a sentence names, when it still lies ahead. */
export function dayAhead(sentence: string, at: Date, timeZone: string): Date | null {
  const latest = at.getTime() + FAR_MS;
  for (const phrase of findDuePhrases(sentence)) {
    const day = pickDueAt(phrase, null, { referenceDate: at, timeZone });
    if (day && day > at && day.getTime() < latest) return day;
  }
  return null;
}

/** The sentences in which the writer takes something on. */
export function promisesIn(words: string): string[] {
  const found = promiseCandidates(words).map((candidate) => candidate.text);
  return sentencesOf(words).filter(
    (sentence) =>
      (WILL_DO.test(sentence) || found.some((part) => sentence.includes(part))) &&
      !NOTHING_OWED.test(sentence) &&
      !ASKS.test(sentence),
  );
}

const firstDay = (sentences: readonly string[], at: Date, timeZone: string): Date | null =>
  sentences
    .flatMap((sentence) => dayAhead(sentence, at, timeZone) ?? [])
    .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

/** "…, or that one?" belongs to the question before it. */
const OTHER_CHOICE = /^\s*(?:or\b|아니면|혹은|还是|還是|或者)/iu;
/** Ends like a question or asks to be told, with or without its mark. */
const A_QUESTION =
  /[^?？.!。！\n]*?(?:[?？]+|(?:나요|까요|가요|지요|는지|인지|은지|던지)(?![가-힣])[^?？.!。！\n]{0,12}[?？]*|알려\s?(?:주|줘)[^?？.!。！\n]*|\blet me know\b)/giu;
/** How many things a mail asks: rather one too many, for then the matter waits. */
export const questionsIn = (text: string): number =>
  (plainWords(text).match(A_QUESTION) ?? []).filter((one) => !OTHER_CHOICE.test(one)).length;

const THANKS = /감사|고마|고맙|\b(?:thanks|thank you)\b|谢|謝/iu;
export const thanksIn = (text: string): boolean => THANKS.test(plainWords(text));

/** The user calls it urgent: the next working day is late already. */
const URGENT =
  /긴급|시급|(?<![가-힣])급(?:하|해|합|히)|최대한\s?빨리|\burgent|\basap\b|\bas soon as (?:possible|you)|\bright away\b|紧急|緊急|急[用需]|[比很挺较較]急|尽快|盡快|马上|馬上/iu;
export const isUrgent = (text: string): boolean => URGENT.test(plainWords(text));

/** Null when nothing can be said for certain: the other side is then waited for. */
export function readOwnWords(text: string, sentAt: Date, timeZone: string): OwnWords | null {
  const own = plainWords(text);
  if (!own) return null;
  const handed = sentencesOf(own).filter(
    (one) => HANDS_OVER.test(one) && !ASKS.test(one) && dayAhead(one, sentAt, timeZone) !== null,
  );
  const promised = [...promisesIn(own), ...handed];
  const dated = promised
    .map((quote) => ({ quote, dueAt: dayAhead(quote, sentAt, timeZone) }))
    .find(({ dueAt }) => dueAt !== null);
  // With a day it stands, whatever else the mail asks; without one a question comes first.
  if (dated) return { kind: "promise", ...dated };
  const sentences = sentencesOf(own);
  if (ASKS.test(own)) return { kind: "asks", dueAt: firstDay(sentences, sentAt, timeZone) };
  if (promised.length > 0) return { kind: "promise", quote: promised[0], dueAt: null };
  if (BUT.test(own) || HOLDS.test(own)) return null;
  const yes = own.length <= MOST_BARE && sentences.some((sentence) => YES.test(sentence));
  return { kind: yes ? "confirms" : "tells" };
}
