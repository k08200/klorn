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

/**
 * What a house writes under every mail: how was it, we never ask for your password, the last word on
 * the rules is ours. The words are those of a demand or of a settlement, and mean neither.
 */
const HOUSE_RE =
  /^(?:(?:how (?:did we do|was (?:this|your|our)\b.{0,30})|rate (?:this|our|your)\b.{0,30}|(?:오늘|이번) ?상담은? ?(?:어떠|만족).{0,30}|(?:상담 품질|답변이 도움).{0,24}|(?:如需)?对本次服务.{0,16}(?:评价|评分).{0,12})[\s:：?？→,，.(]*(?:(?:30초 )?설문|별점 남기기|good \/ not so good|请点击)?[\s:：→]*(?:https?:\S+)?|(?!.{0,40}\b(?:but|however|unless)\b).{0,40}\b(?:will )?never ask (?:you )?(?:for )?your (?:PIN|password|passcode|card (?:number|details))\b.{0,24}|(?!.{0,40}(?:지만|는데)).{0,24}(?:비밀번호|인증번호|카드번호)(?:를|을) ?(?:묻지|요구하지|물어보지) ?않습니다\.?|.{0,16}不会.{0,12}(?:索要|询问|索取).{0,8}(?:密码|验证码)[。.]?|.{0,16}(?:保留|享有|拥有).{0,20}最终解释权[。.]?)$/i;

/** A long link is known by its house; what follows is for machines. */
const shortLinks = (x) => x.replace(/https?:\/\/[^\s<>()\]]{61,}/g, (u) => `${u.match(/^https?:\/\/[^/?#\s]+/)[0]}/…`);
/** "*When is it?*" and "**When is it?**" came from a mail with bold words. */
const noStars = (x) => x.replace(/(?<![\w*])(\*{1,2})(?=\S)([^*\n]+?)(?<=\S)\1(?![\w*])/g, "$2");

export function tidyText(text) {
  const lines = noStars(String(text ?? "")).split("\n").map(shortLinks);
  const bare = (x) => x.trim().replace(/^[※*◈★☆■□▶#>~·•\[\]\s-]+(?=[\p{L}])/u, "").replace(/[★☆◈#]+$/, "").trim();
  const kept = lines.filter((x) => ![AI_NOTE_RE, TO_AN_AI_RE, FRAME_RE, HOUSE_RE].some((re) => re.test(x.trim()) || re.test(bare(x))));
  const out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // A mail that is nothing but such lines stays as it is: there is something to look at.
  return out || String(text ?? "");
}

/** The new mail and those before it, as the readings and the checks see them. */
export const tidy = ({ mail, mails }) => ({
  mail: { ...mail, body: tidyText(mail.body) },
  mails: mails.map((m) => ({ ...m, text: tidyText(m.text) })),
});
