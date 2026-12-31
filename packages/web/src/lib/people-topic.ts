/**
 * What a mail is about in a few words, cut from its own subject: "계약서 수정안 확인
 * 부탁드립니다" → "계약서 수정안". Only words the subject has, no model call; null
 * when what is left would not read well, and the caller shows the subject.
 */

/** "Re:", "[External]", "(광고)" and the like, before the words. */
const PREFIX =
  /^\s*(?:(?:re|fwd?|aw|回复|转发|답장|전달)\s*[:：]|\[[^\]]*\]|\([^)]*\)|【[^】]*】)\s*/i;

const KO_MAX = 9;
const LATIN_MAX = 18;

/** Asking, telling and politeness at the end of a Korean subject; taken off one by one. */
const KO_ASK =
  /\s*(?:(?:좀\s*)?(?:부탁|요청|문의|안내|공유|회신|전달|송부)(?:\s?(?:드립니다|드려요|드릴게요|드리겠습니다|합니다|해요|해 ?주세요|바랍니다))?|(?:보내|제안\s?)\s?(?:드립니다|드려요|드릴게요|드리겠습니다)|확인(?:해)?\s?(?:주세요|바랍니다)?|(?:주|하)시기 바랍니다|어떠세요|어떠신가요|어떨까요|가능(?:할까요|하신가요|한가요)|(?:에\s*)?(?:관련|대한|관한)(?:하여|해서)?|(?:의|에)?\s?건)$/;
/** An ending that makes it a sentence, or a word that points at a missing one. */
const KO_SENTENCE =
  /(?:다|요|까|죠|네|나|는지|던지|면|[아어해려면]서|고|며|은|는|이|가|에|의|로|와|과|도|만|한|된|할|해)$/;
/** Names that only look like such an ending. */
const KO_NOUN =
  /(?:회의|문의|논의|이의|차이|나이|높이|길이|단가|휴가|평가|허가|원가|시가|증가|추가|이해|결과|효과|성과|가족여행|경로|통로|진로|제도|지도|속도|한도|의사|공고|보고|광고|재고|창고|원고|사고|신고)$/;

/** Words that hold a sentence, not a name. */
const EN_SENTENCE =
  /^(?:i|we|you|they|it|he|she|this|that|there|here|can|could|would|will|shall|should|may|might|do|does|did|is|are|am|was|were|have|has|had|please|let|let's|what|when|where|who|why|how|which|if|just|thanks|thank|hi|hello|hey|don't|a|an|new|your|my|our|quick|following|checking|reminder|re|no|yes|not|still|any|all|some|last|next|final|\d.*)$/i;
const EN_LEAD =
  /^(?:(?:question|request|inquiry|enquiry|reminder|update|follow[- ]?up)\s+(?:about|on|for|regarding|re)\s+|(?:about|regarding|concerning)\s+)?(?:(?:the|your|our|my)\s+)?/i;
const EN_JOIN =
  /\s+(?:for|on|in|at|to|by|from|with|about|of|and|or|is|are|was|has|before|after|until|due|needs?|please|&)\s.*$/i;

function koreanTopic(subject: string): string | null {
  let text = subject;
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(KO_ASK, "").trim();
    if (next === text) break;
    text = next;
  }
  if (text !== subject) text = text.replace(/[을를]$/, "");
  const words = text.split(/\s+/);
  if (!text || text.length > KO_MAX || words.length > 3) return null;
  // What was not cut at all may be a name ("투자 제안서") or half a thought.
  return KO_SENTENCE.test(text) && !KO_NOUN.test(text) ? null : text;
}

function englishTopic(subject: string): string | null {
  const text = subject.replace(EN_LEAD, "").replace(EN_JOIN, "").trim();
  const words = text.split(/\s+/);
  if (!text || text.length > LATIN_MAX || words.length > 3) return null;
  if (EN_SENTENCE.test(words[0])) return null;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function subjectTopic(subject: string): string | null {
  let text = subject.trim();
  for (let i = 0; i < 5 && PREFIX.test(text); i += 1) text = text.replace(PREFIX, "");
  // The first part carries the matter: "Contract: 30 or 45 days?", "계약서 수정본, 오늘 …".
  text = text.split(/\s*[,，:：?？!！;|]\s*|\s+[-–—]\s+|\s*[.。](?:\s|$)/)[0].trim();
  if (!text || /[@/\\<>_#]|\d{4,}/.test(text)) return null;
  if (/[가-힣]/.test(text)) return koreanTopic(text);
  if (/^[\p{Script=Latin}\d\s'’&-]+$/u.test(text)) return englishTopic(text);
  return null;
}

/** Said after the document it is a version of: "계약서 수정안" → "계약서". */
const KO_VERSION = /\s+(?:수정안|수정본|최종본|최종안|초안|사본|원본|검토|변경|견적|서명)$/;
const HEADLINE_MAX = { ko: 6, en: 14 } as const;

/** The same, short enough to lead the headline; null: the headline counts instead. */
export function headlineTopic(subject: string, locale: string): string | null {
  const topic = subjectTopic(subject);
  if (!topic) return null;
  const korean = /[가-힣]/.test(topic);
  // A Korean word in an English sentence, or the other way round, is no headline.
  if (locale === "ko" && korean) {
    const short = topic.replace(KO_VERSION, "");
    return short.length >= 2 && short.length <= HEADLINE_MAX.ko && !/\d/.test(short) ? short : null;
  }
  if (locale === "en" && !korean) return topic.length <= HEADLINE_MAX.en ? topic : null;
  return null;
}
