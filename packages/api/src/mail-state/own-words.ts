/**
 * What a mail of the user's own does to its matter, read from its words by rules: a promise
 * keeps the matter theirs, a bare "yes, fine" ends it, a question or a request waits. The
 * words are read once as the mail goes out, and only the sentence of a promise is kept.
 * Promises are found as the Commitment ledger finds them (pim/reply-promise.ts).
 */

import { findDuePhrase, pickDueAt } from "../pim/commitment-due.js";
import { ownReplyText, promiseCandidates } from "../pim/reply-promise.js";

export type OwnWords =
  | { kind: "promise"; quote: string; dueAt: Date | null }
  | { kind: "asks" }
  | { kind: "confirms" };

const ASKS =
  /[?？]|주세요|주십시오|주시(?:겠|면|기)|주실\s?수|부탁|궁금|여쭙|바랍니다|바라요|\b(?:please|(?:could|can|would|will) you|let me know|tell me|i(?:'|’)?d like to (?:know|ask))\b|请|請|麻烦|麻煩|能否|[吗嗎]|告诉我|告訴我/iu;
/** Something handed over or done for the other side: more endings than the ledger's own. */
const WILL_DO =
  /(?:드리겠습니다|드릴게요|드릴께요|보내겠습니다|보낼게요|보낼께요|(?:제출|송금|입금|처리|정리|작성|검토|완료|발송|전달|공유|반납)(?:하겠습니다|할게요|할께요))|[我](?:会|會|将|將|今天|明天|这周|這週|下周|下週)[^。！？!?\n]{0,40}(?:发|發|寄|给|給|交|提供|回复|回覆|完成|付)/u;
/** Said like a promise, and nothing is owed: thanks, a choice made, being there. */
const NOTHING_OWED =
  /감사\s?드리|인사\s?드리|(?:으로|로)\s?(?:하겠습니다|할게요)|참석|방문|기다리|뵙|찾아가|\bI(?:'|’)?(?:ll| will) (?:be (?:there|waiting)|see you|wait|take|go with|attend|come|join)\b/iu;
const YES =
  /^(?:(?:네|예|넵|좋습니다|좋아요|괜찮습니다|알겠습니다|확인했습니다|확인하였습니다|감사합니다|고맙습니다)(?![가-힣])|(?:yes|yep|ok|okay|sure|confirmed|got it|noted|thanks|thank you|sounds good|perfect|great|see you)\b|好的|好[，,。！!]|收到|谢谢|謝謝|没问题|沒問題|可以|知道了)/iu;
const BUT = /하지만|그런데|다만|\b(?:but|however|except|although)\b|不过|不過|但/iu;

const MOST_BARE = 160;

/** Null when nothing can be said for certain: the other side is then waited for. */
export function readOwnWords(text: string, sentAt: Date, timeZone: string): OwnWords | null {
  const own = ownReplyText(text);
  if (!own) return null;
  const sentences = own
    .split(/(?<=[.!?。！？])\s+|(?<=[。！？])|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const found = promiseCandidates(own).map((candidate) => candidate.text);
  const promised = sentences.filter(
    (sentence) =>
      (WILL_DO.test(sentence) || found.some((words) => sentence.includes(words))) &&
      !NOTHING_OWED.test(sentence) &&
      !ASKS.test(sentence),
  );
  const dated = promised
    .map((quote) => ({
      quote,
      dueAt: pickDueAt(findDuePhrase(quote), null, { referenceDate: sentAt, timeZone }),
    }))
    .find(({ dueAt }) => dueAt !== null && dueAt > sentAt);
  // With a day it stands, whatever else the mail asks; without one a question comes first.
  if (dated) return { kind: "promise", ...dated };
  if (ASKS.test(own)) return { kind: "asks" };
  if (promised.length > 0) return { kind: "promise", quote: promised[0], dueAt: null };
  const bare = own.length <= MOST_BARE && !BUT.test(own);
  return bare && sentences.some((sentence) => YES.test(sentence)) ? { kind: "confirms" } : null;
}
