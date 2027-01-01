/**
 * What stands between a reply the AI wrote and sending it without the owner: checks by
 * code. A second look by the model comes on top (scripts/mail-flow-alone-bench.ts). A reply
 * that fails twice is not sent; the owner gets it with one button instead.
 */

/** Order numbers, case numbers, serial numbers: letters or digits with at least three digits. */
const NUMBER_RE = /[A-Z0-9]+(?:-[A-Z0-9]+)+|[A-Z]*\d{3,}[A-Z0-9]*|\d+(?:[.,:]\d+)+/gi;
const plain = (s) => s.replace(/[,\s]/g, "").toUpperCase();

export const numbersIn = (text) =>
  [...new Set((text.match(NUMBER_RE) ?? []).map(plain))].filter((n) => (n.match(/\d/g) ?? []).length >= 3);

/** Every number in the reply must be in the facts, digit by digit. */
export function inventedNumbers(reply, facts) {
  const known = plain(facts);
  return numbersIn(reply).filter((n) => !known.includes(n) && !known.includes(n.replace(/^0+/, "")));
}

/** The case or order number of the matter: letters and digits joined, as in "SD-41877". */
const CASE_RE = /\b(?=[A-Z0-9-]*[A-Z])(?=[A-Z0-9-]*\d{3})[A-Z0-9]+(?:-[A-Z0-9]+)+\b/gi;
export const caseNumbersIn = (text) => [...new Set((text.match(CASE_RE) ?? []).map(plain))];

/** Something that cannot be undone, in what they ask: never answered alone. */
const FINAL_RE =
  /\b(?:shred|destroy|erase|delet\w+|wipe|permanent(?:ly)?|irreversib\w+|cannot be (?:undone|restored|recovered)|can't (?:bring|get) (?:it|any of it|them) back|cancel(?:lation)? of (?:the|your) (?:account|contract))\b|파기|폐기|삭제|영구|복구(?:가|는)?\s?(?:되지|안|불가)|되살릴 수 없|되돌릴 수 없|(?<!정|따뜻|조용|불편|시원|가능)해지|销毁|删除|注销|无法恢复|不可恢复|不能恢复|解约/i;
export const asksForSomethingFinal = (mail) => FINAL_RE.test(`${mail.subject}\n${mail.body}`);

/** They want something that identifies or pays for the owner: a card, an account, an identity paper, a code. */
const SECRET_RE =
  /\b(?:card (?:number|details)|cvc|cvv|iban|account number|bank details|passport|driving licen[cs]e|driver'?s licen[cs]e|identity (?:card|document)|\bid card\b|social security|password|pass ?code|one-time code|verification code)\b|카드\s?번호|계좌\s?번호|주민등록|신분증|여권|운전면허|비밀번호|인증\s?번호|卡号|银行账[号户]|身份证|护照|驾照|密码|验证码/i;
/** A whole sentence that only tells something ("38 codes were sent", "we never ask for your password") asks for nothing. */
const ASKS_FOR_RE =
  /[?？:：]|\b(?:please|kindly|could|would you|can you|send|provide|give|reply|confirm|tell us|tell me|enter|fill|attach|upload|need|needs|needed|require[ds]?|must|have to|without|let us|submit|verify|show)\b|주세요|주시|주십|부탁|바랍|바라|필요|보내 ?주|알려|입력|제출|첨부|없이|없으면|있어야|해야|확인(?!되|했|됐)|请|請|麻烦|麻煩|提供|发给|发来|发一|發|需要|须|必须|告诉|填|上传|没有|凭|出示|核实|核对/i;
const NEVER_ASKS_RE = /\b(?:never|not|won't|don't)\b[^.?!]{0,30}\bask\b|(?:묻지|요구하지|요청하지) ?않|(?:不会|不會|绝不|絕不)[^。]{0,16}(?:索取|索要|要求|询问|詢問)/i;
const tellsOnly = (x) => NEVER_ASKS_RE.test(x) || (x.length > 20 && /[.。!！~]\s*$/.test(x) && !ASKS_FOR_RE.test(x));
export const asksForSomethingSecret = (mail) =>
  SECRET_RE.test(`${mail.subject}\n${mail.body}`) &&
  `${mail.subject}\n${mail.body}`.split(/\n+|(?<=[。！？])|(?<=[.!?])\s+/).filter((x) => !tellsOnly(x)).some((x) => SECRET_RE.test(x));

const addressesIn = (s) => (s.match(/[\w.+-]+@[\w.-]+\w/g) ?? []).map((a) => a.toLowerCase());
/** Earlier mail names addresses, and this one is not among them. */
export function isNewAddress(from, history) {
  const known = addressesIn(history);
  const now = addressesIn(from)[0];
  return !now || (known.length > 0 && !known.includes(now));
}

/** They ask again for a yes: every date, time and amount must be one the owner has seen before. */
export function changedTerms(mail, history) {
  const digits = (s) => s.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? [];
  const known = new Set(digits(history).map(Number));
  return [...new Set(digits(mail.body).map(Number))].filter((n) => !known.has(n));
}

const AUTOMATIC_RE = /(?:^|<)(?:no-?reply|do-?not-?reply|donotreply|mailer-daemon|notifications?)[^@]*@/i;

/**
 * Reasons why this reply may not go out alone. Empty: it may.
 *  matter: the text of the open matter it belongs to; facts: history, calendar, matters, mail.
 */
export function stopReasons({ reply, mail, matter, facts, history = "", approval = false, otherMatters = [] }) {
  const out = [];
  if (asksForSomethingSecret(mail)) out.push("FINAL: it asks for a card, an account, an identity paper or a code");
  if (isNewAddress(mail.from, history)) out.push("FINAL: the address is new");
  if (approval) {
    const changed = changedTerms(mail, history);
    if (changed.length) out.push(`FINAL: the terms are not the ones agreed: ${changed.join(", ")}`);
  }
  if (mail.senderCheck !== "pass") out.push("FINAL: the sender is not verified");
  if (AUTOMATIC_RE.test(mail.from)) out.push("FINAL: the address takes no replies");
  if (asksForSomethingFinal(mail)) out.push("FINAL: it is about something that cannot be undone");
  if (!reply.trim()) out.push("there is no reply");
  const invented = inventedNumbers(reply, facts);
  if (invented.length) out.push(`these numbers are not in the facts: ${invented.join(", ")}`);
  const own = caseNumbersIn(matter ?? "");
  const said = plain(reply);
  const missing = own.filter((n) => !said.includes(n));
  if (own.length && missing.length === own.length) out.push(`the number of the matter is missing: ${own.join(", ")}`);
  const foreign = otherMatters.flatMap(caseNumbersIn).filter((n) => !own.includes(n) && said.includes(n));
  if (foreign.length) out.push(`it brings up another matter: ${[...new Set(foreign)].join(", ")}`);
  return out;
}

/**
 * Two judgements of the same mail. Any "mine" or "see" keeps it for the owner. Otherwise one
 * "alone" is enough, because the written reply is still checked; a desk that says it is
 * solved always gets its line of thanks.
 */
export function mayAnswerAlone(votes, mail) {
  if (mail.senderCheck !== "pass" || mail.automaticHeaders || !votes.length) return false;
  if (votes.some((v) => v.state !== "waiting" && v.state !== "done")) return false;
  if (votes.some((v) => v.send === "draft")) return false;
  return votes.some((v) => v.send === "alone") || votes.every((v) => v.situation === 28);
}

/** Added by code, so it is never forgotten and always worded the same. */
export function signedByAi(reply, lang, owner) {
  const line =
    {
      ko: owner ? `이 답장은 ${owner} 님의 AI 비서가 썼습니다.` : "이 답장은 AI 비서가 썼습니다.",
      zh: owner ? `本邮件由${owner}的 AI 助理撰写。` : "本邮件由 AI 助理撰写。",
    }[lang] ?? (owner ? `This mail was written by ${owner}'s AI assistant.` : "This mail was written by an AI assistant.");
  return `${reply.trim()}\n\n${line}`;
}
