const TERM = String.raw`(?:\b(?:(?:verification|security|sign[ -]?in|log[ -]?in|authentication)\s+code|one[ -]time\s+(?:passcode|password|code)|otp)\b|인증\s*(?:번호|코드)|일회용\s*(?:비밀번호|코드)|(?:验证|校验|动态|登录)码|(?:动态|一次性)密码)`;
const SUBJECT_TERM = new RegExp(TERM, "iu");
/** 4 to 8 digits, or six written as "402 918" or "402-918". */
const VALUE = String.raw`(\d{3}[ -]\d{3}(?![ -]\d)|\d{4,8})`;
const DIGITS = String.raw`(?<![\p{L}\p{N}_])${VALUE}(?:(?=입니다(?:\s|[.!。]|$))|(?![\p{L}\p{N}_]|[./-]\d))`;
const AFTER_TERM = String.raw`(?:${TERM}|\b(?:your|the)\s+code\b)(?:[\s:：#=–-]|\bis\b|은|는|是|为|【|「){1,24}${DIGITS}`;
const BEFORE_TERM = String.raw`${DIGITS}\s+(?:is\s+(?:your\s+)?[^\r\n\d]{0,45}|(?:사용할|은|는)\s*)${TERM}`;
/** "771205 是您的验证码": Chinese writes no space after the number. */
const BEFORE_TERM_ZH = String.raw`(?<![\p{L}\p{N}_])${VALUE}\s*(?:是|为)[^\r\n\d]{0,20}${TERM}`;
const SINGLE_LINE = new RegExp(String.raw`^\s*${DIGITS}\s*$`, "u");
const USE_TO_SIGN_IN = new RegExp(String.raw`\buse\s+${DIGITS}\s+to\s+(?:sign|log)\s*in\b`, "giu");

/**
 * "Your code: 402913", "402913 is your Acme code": the subject is the code and
 * names no purpose. A shop can write that too, so its body must speak of signing
 * in or of minutes before the code is read (and the mail tidied).
 */
const NOT_A_SIGN_IN = String.raw`(?!(?:[\p{L}\p{N}.&'-]+\s+){0,2}(?:discount|promo\w*|coupon|voucher|gift|order|booking|reservation|tracking|zip|postal|area|country|dress|invit\w*|referral|reward|error|source)\b)`;
const BARE_CODE = String.raw`your\s+${NOT_A_SIGN_IN}(?:[\p{L}\p{N}.&'-]+\s+){0,3}code`;
const BARE_SUBJECT = new RegExp(
  String.raw`(?:\b${BARE_CODE}\b(?:[\s:：#=–-]|\bis\b){1,6}${DIGITS}|${DIGITS}\s+is\s+${BARE_CODE})\s*[.!]?\s*$`,
  "iu",
);
const SIGN_IN_BODY =
  /\b(?:sign|log)(?:ing)?[ -]?in\b|\bverify\b|\bverification\b|\b\d{1,2}\s*min(?:ute)?s?\b|로그인|인증|\d+\s*분|登录|验证|\d+\s*分钟/iu;

/** How long a code mail is about a live code: it can be copied, then auto-tidy may move it. */
export const VERIFICATION_CODE_TTL_MS = 10 * 60_000;

export function isVerificationSubject(subject: string): boolean {
  const start = subject.slice(0, 512);
  return SUBJECT_TERM.test(start) || BARE_SUBJECT.test(start);
}

const digitsOf = (value: string) => value.replace(/\D/g, "");

/** Only an explicit verification subject and a single distinct, contextual numeric value. */
export function parseVerificationCode(
  subject: string,
  snippet: string | null,
  body?: string | null,
): string | null {
  if (!isVerificationSubject(subject)) return null;
  const named = SUBJECT_TERM.test(subject.slice(0, 512));
  if (!named && !SIGN_IN_BODY.test(`${snippet ?? ""}\n${(body ?? "").slice(0, 4096)}`)) return null;
  const codes = new Set<string>();
  if (!named) {
    const bare = BARE_SUBJECT.exec(subject.slice(0, 512));
    if (bare) codes.add(digitsOf(bare[1] ?? bare[2] ?? ""));
  }
  for (const field of [subject.slice(0, 512), snippet?.slice(0, 1024), body?.slice(0, 4096)]) {
    if (!field) continue;
    for (const pattern of [
      new RegExp(AFTER_TERM, "giu"),
      new RegExp(BEFORE_TERM, "giu"),
      new RegExp(BEFORE_TERM_ZH, "giu"),
      USE_TO_SIGN_IN,
    ]) {
      for (const match of field.matchAll(pattern)) codes.add(digitsOf(match[1]));
    }
  }
  // Some clear templates put their code by itself on a line of the plain body.
  for (const line of (body ?? "").slice(0, 4096).split(/\r?\n/)) {
    const value = SINGLE_LINE.exec(line)?.[1];
    if (value) codes.add(digitsOf(value));
  }
  return codes.size === 1 ? ([...codes][0] ?? null) : null;
}

/** When the code this mail carries stops being offered; null when it has no readable, live one. */
export function verificationCodeExpiry(
  mail: { subject: string; snippet: string | null; body?: string | null; receivedAt: Date },
  now: Date,
): Date | null {
  const expiresAt = new Date(mail.receivedAt.getTime() + VERIFICATION_CODE_TTL_MS);
  if (expiresAt <= now) return null;
  return parseVerificationCode(mail.subject, mail.snippet, mail.body) === null ? null : expiresAt;
}
