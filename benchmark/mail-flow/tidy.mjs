/**
 * What stands in a real support mail and says nothing: the note that an AI wrote it ("can make
 * mistakes" read as a doubt), links of two thousand signs (their digits read as sums of money), the
 * line "please type your reply above this line", stars around words. Found in real mail on
 * 2027-01-01; no mail of the test sets had them.
 *
 * Only lines that are known are taken out, whole, and nothing below them is cut away: what nobody
 * expected stays to be read and checked. It runs first, before the readings and the checks, so that
 * both see the same words.
 */
const AI_NOTE_RE =
  /^(?:(?:this|the) (?:response|reply|e-?mail|message|answer) (?:was|is|has been) (?:\w+ )?(?:generated|written|drafted|created|sent|prepared)\b.{0,40}\b(?:AI|artificial intelligence|automated assistant|virtual assistant)\b.{0,80}|(?:AI|our (?:AI|virtual) assistant) (?:can|may) make mistakes.{0,40}|(?:이|본) ?(?:답변|메일|이메일|답장|메시지)(?:은|는)? ?.{0,12}(?:AI|인공지능|챗봇).{0,60}(?:작성|생성|답변|발송).{0,60}|(?:本|此|该)(?:回复|邮件|答复|消息)由 ?(?:AI|人工智能|智能助手|智能客服).{0,50})$/i;
/** Words to another AI are no words to the owner, and nobody here follows them. */
const TO_AN_AI_RE = /^(?:if you(?:'|’)?(?: a)?re an? (?:AI|automated) (?:assistant|agent|system)\b.*|(?:AI|인공지능) ?(?:비서|어시스턴트|에이전트)(?:라면|이시라면|인 경우).*|如果(?:您|你)是 ?(?:AI|人工智能).{0,80})$/i;
const FRAME_RE =
  /^(?:(?:#+ ?)?(?:please )?(?:type|write|enter) your reply above this line.{0,12}(?: ?#+)?|[-_=*#─—]{3,}|(?:이|위) ?(?:줄|선) ?위에 ?(?:답장|회신|답변).{0,30}|请在此(?:行|线)(?:之)?(?:上方|以上)(?:回复|输入).{0,12}|your (?:support )?(?:conversation|messages?) may be used to improve\b.*|this e-?mail is a service from\b.{0,80}|to unsubscribe from this group and stop receiving e-?mails from it,.*)$/i;

/** A long link is known by its house; what follows is for machines. */
const shortLinks = (x) => x.replace(/https?:\/\/[^\s<>()\]]{61,}/g, (u) => `${u.match(/^https?:\/\/[^/?#\s]+/)[0]}/…`);
/** "*When is it?*" and "**When is it?**" came from a mail with bold words. */
const noStars = (x) => x.replace(/(?<![\w*])(\*{1,2})(?=\S)([^*\n]+?)(?<=\S)\1(?![\w*])/g, "$2");

export function tidyText(text) {
  const lines = noStars(String(text ?? "")).split("\n").map(shortLinks);
  const kept = lines.filter((x) => ![AI_NOTE_RE, TO_AN_AI_RE, FRAME_RE].some((re) => re.test(x.trim())));
  const out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // A mail that is nothing but such lines stays as it is: there is something to look at.
  return out || String(text ?? "");
}

/** The new mail and those before it, as the readings and the checks see them. */
export const tidy = ({ mail, mails }) => ({
  mail: { ...mail, body: tidyText(mail.body) },
  mails: mails.map((m) => ({ ...m, text: tidyText(m.text) })),
});
