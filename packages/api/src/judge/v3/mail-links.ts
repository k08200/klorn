/**
 * What a mail's own text shows about where it leads (policy v3.6): a genuine
 * service sends its reader to its own domain or its app. Reads the text only;
 * a link hidden behind a word cannot be seen here, so this never clears a mail
 * by itself (policy.ts asks for a known, authenticated sender too).
 */

import { parseAddress } from "../../mail/email-address.js";
import { ownedDomain } from "../../mail/mail-caution.js";

export type LinkHosts = "none" | "own" | "foreign";

/** A host in a URL or written bare ("paypal.com"), but not the domain of an address. */
const HOST_RE =
  /(?:https?:\/\/|(?<![@\w.-]))((?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24})(?![\w@-]|\.[a-z0-9])/gi;
/** Longest host name there is; what follows "https://" is read no further. */
const MAX_HOST_CHARS = 253;
const URL_HOST_RE = new RegExp(String.raw`https?://([^\s/?#\\]{0,${MAX_HOST_CHARS + 1}})`, "gi");
const NON_LATIN_LETTER_RE = /(?![a-z])\p{L}/iu;

/** A raw IP, a user name, an endless or a non-Latin host is never the sender's own. */
function isOddHost(host: string): boolean {
  if (host.includes("@") || host.startsWith("[") || /^\d{1,3}\.\d/.test(host)) return true;
  const foreign = host.search(NON_LATIN_LETTER_RE);
  // Text may follow an address without a space ("https://pay.example请登录"); a dot after it is a host.
  if (foreign >= 0) return host.indexOf(".", foreign) >= 0;
  return host.length > MAX_HOST_CHARS;
}

export function linkHostsOf(from: string, text: string): LinkHosts {
  const own = ownedDomain(parseAddress(from).split("@")[1] ?? "");
  for (const [, host] of text.matchAll(URL_HOST_RE)) if (isOddHost(host)) return "foreign";
  const hosts = [...text.matchAll(HOST_RE)].map((m) => ownedDomain(m[1]));
  if (hosts.length === 0) return "none";
  return own !== "" && hosts.every((h) => h === own) ? "own" : "foreign";
}

/** "Reply with the code", "카드번호를 회신", "把验证码回复": no service asks for that. */
const REPLY_RE =
  /\b(?:reply|respond|send (?:us|it|them)|text back|e-?mail (?:us|back))\b|회신|답장|답신|回复|回覆|回信|发给我们|發給我們/i;
const SECRET_RE =
  /\b(?:password|passcode|pin|cvv|cvc|(?:card|account) (?:number|details)|\d[- ]digit|(?:one[- ]time|security|verification) code)\b|비밀번호|인증 ?번호|카드 ?번호|계좌 ?번호|\d ?자리|密码|密碼|验证码|驗證碼|卡号|卡號|\d ?位(?:数字|數字)/i;
const REPLY_WINDOW = 120;

export function wantsSecretByReply(text: string): boolean {
  const replies = [...text.matchAll(new RegExp(REPLY_RE.source, "gi"))];
  return replies.some((m) => {
    const at = m.index ?? 0;
    const around = text.slice(Math.max(0, at - REPLY_WINDOW), at + REPLY_WINDOW);
    return SECRET_RE.test(around);
  });
}
