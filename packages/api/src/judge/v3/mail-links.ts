/**
 * What a mail's own text shows about where it leads (policy v3.6): a genuine
 * service sends its reader to its own domain or its app. Reads the text only;
 * a link hidden behind a word cannot be seen here, so this never clears a mail
 * by itself (policy.ts asks for a known, authenticated sender too).
 */

import { parseAddress } from "../../mail/email-address.js";
import { ownedDomain } from "../../mail/mail-caution.js";

export type LinkHosts = "none" | "own" | "foreign";

/**
 * Where a link starts: a scheme, or "www." that mail apps turn into one. What
 * follows is read as a browser would, or not at all.
 */
const LINK_START_RE = /([a-z][a-z0-9+.-]{0,20}):\/\/|(?<![\w@.-])(?=www\.)/gi;
/** Longest host name there is, and a little of what follows it. */
const LINK_READ_CHARS = 300;
const CLEAN_HOST_RE = /^((?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24})(?::\d{1,5})?(?![\w%\\@:-])/i;
/** Browsers read these as dots too. */
const ANY_DOT = "[.\\u3002\\uff0e\\uff61]";
/** The host goes on after the part that parsed, or has a user name in it. */
const HOST_GOES_ON_RE = new RegExp(
  `^[\\p{L}\\p{M}\\p{N}\\p{Cf}_-]*(?:${ANY_DOT}[\\p{L}\\p{N}\\p{Cf}_-]|[@\\\\%])`,
  "u",
);

/** The host of one link, or null when it does not parse cleanly. */
function hostOf(link: string): string | null {
  const m = CLEAN_HOST_RE.exec(link);
  if (!m) return null;
  return HOST_GOES_ON_RE.test(link.slice(m[0].length)) ? null : m[1];
}

/** A name written without a scheme ("paypal.com"), but not the domain of an address. */
const BARE_NAME_RE = /(?<![@\w.-])[a-z0-9-]+(?:\.[a-z0-9-]+)+(?![\w@-])/gi;
/** "3.5" and "203.0.113.7" are numbers, not places; "file.x" is no domain. */
const DOMAIN_ENDING_RE = /\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)$/i;

/** Every host the text leads to; null for a link that cannot be read. */
function* hostsIn(text: string): Generator<string | null> {
  for (const m of text.matchAll(LINK_START_RE)) {
    const scheme = m[1]?.toLowerCase();
    if (scheme && scheme !== "http" && scheme !== "https") yield null;
    const start = (m.index ?? 0) + m[0].length;
    yield hostOf(text.slice(start, start + LINK_READ_CHARS));
  }
  for (const [name] of text.matchAll(BARE_NAME_RE)) {
    if (DOMAIN_ENDING_RE.test(name)) yield name;
  }
}

/** "own" and "none" may clear a mail, so anything unreadable is "foreign". */
export function linkHostsOf(from: string, text: string): LinkHosts {
  const own = ownedDomain(parseAddress(from).split("@")[1] ?? "");
  let found: LinkHosts = "none";
  for (const host of hostsIn(text)) {
    if (host === null || own === "" || ownedDomain(host) !== own) return "foreign";
    found = "own";
  }
  return found;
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
