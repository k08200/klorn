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

/** How long a code mail is about a live code: it can be copied, then auto-tidy may move it. */
export const VERIFICATION_CODE_TTL_MS = 10 * 60_000;

export function isVerificationSubject(subject: string): boolean {
  return SUBJECT_TERM.test(subject.slice(0, 512));
}

const digitsOf = (value: string) => value.replace(/\D/g, "");

/** Only an explicit verification subject and a single distinct, contextual numeric value. */
export function parseVerificationCode(
  subject: string,
  snippet: string | null,
  body?: string | null,
): string | null {
  if (!isVerificationSubject(subject)) return null;
  const codes = new Set<string>();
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
