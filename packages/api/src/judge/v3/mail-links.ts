/**
 * What a mail shows about where it leads (policy v3.6): a genuine service sends
 * its reader to its own domain or its app. Read from the text and, apart, from
 * the HTML, where a link hides behind a word. This never clears a mail by itself
 * (policy.ts asks for a known, authenticated sender too), and whatever cannot be
 * read counts as leading elsewhere.
 *
 * Not seen here: a service that shows its users' files and requests under its own
 * main host (a shared file, an invoice made by a stranger). A phone number in it
 * is (asksToCall).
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

/** Hosts where a service publishes what its users write, under its own domain. */
const USER_CONTENT_HOSTS: ReadonlySet<string> = new Set([
  ...["sites", "docs", "drive", "forms", "script", "groups"].map((h) => `${h}.google.com`),
  ...["forms", "sway"].map((h) => `${h}.office.com`),
  ...["gist.github.com", "onedrive.live.com", "docs.qq.com"],
  ...["blog", "cafe", "form", "smartstore"].map((h) => `${h}.naver.com`),
  ...["pf", "open"].map((h) => `${h}.kakao.com`),
]);

/** Domains handed out by the name: "a.zendesk.com" and "b.zendesk.com" are two owners. */
const TENANT_DOMAINS: ReadonlySet<string> = new Set([
  ...["zendesk.com", "freshdesk.com", "myshopify.com", "sharepoint.com", "onmicrosoft.com"],
  ...["atlassian.net", "slack.com", "github.io", "vercel.app", "netlify.app", "web.app"],
  ...["firebaseapp.com", "appspot.com", "pages.dev", "workers.dev", "herokuapp.com"],
  ...["blogspot.com", "wordpress.com", "wixsite.com", "notion.site", "tistory.com", "cafe24.com"],
]);

/** The part of a host one owner controls. */
function ownerOf(host: string): string {
  const domain = ownedDomain(host);
  if (!TENANT_DOMAINS.has(domain)) return domain;
  return host.toLowerCase().split(".").filter(Boolean).slice(-3).join(".");
}

/** What follows the host of a link, as far as it is read. */
const LINK_TAIL_CHARS = 2000;
const LINK_TAIL_RE = /^[^\s<>"'`]*/;
const NESTED_LINK_RE = /(?:https?:)?[/\\]{2}([^/\\?#&\s]+)/gi;
/** "?url=evil.example", "/amp/s/evil.example": a bare host the link passes its reader on to. */
const PASSED_ON_RE =
  /(?:[?&#;](?:u|url|uri|q|to|go|goto|next|link|target|dest|destination|redir|redirect|redirect_?(?:to|ur[il])|return|return_?(?:to|url)|continue|forward)=|\/amp\/(?:s\/)?)((?:[a-z0-9-]+\.)+[a-z]{2,24})/gi;

function decoded(tail: string): string {
  let text = tail;
  for (let round = 0; round < 3 && text.includes("%"); round++) {
    // Byte by byte: one bad escape must not stop the rest from being read.
    text = text.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  return text;
}

/** The hosts a link names after its own: where a redirect on a genuine domain goes. */
function* passedOn(tail: string): Generator<string | null> {
  const text = decoded(LINK_TAIL_RE.exec(tail)?.[0] ?? "");
  for (const [, host] of text.matchAll(NESTED_LINK_RE)) yield hostOf(host);
  for (const [, host] of text.matchAll(PASSED_ON_RE)) yield host;
}

/** More links than a notice has. */
const MAX_LINKS = 400;

/** Every host the text leads to; null for a link that cannot be read. */
function* hostsIn(text: string): Generator<string | null> {
  let links = 0;
  for (const m of text.matchAll(LINK_START_RE)) {
    if (++links > MAX_LINKS) yield null;
    const scheme = m[1]?.toLowerCase();
    if (scheme && scheme !== "http" && scheme !== "https") yield null;
    const start = (m.index ?? 0) + m[0].length;
    const host = hostOf(text.slice(start, start + LINK_READ_CHARS));
    yield host;
    if (host === null) continue;
    const end = start + host.length;
    yield* passedOn(text.slice(end, end + LINK_TAIL_CHARS));
  }
  for (const [name] of text.matchAll(BARE_NAME_RE)) {
    if (DOMAIN_ENDING_RE.test(name)) yield name;
  }
}

function judgeHosts(from: string, hosts: Iterable<string | null>): LinkHosts {
  const own = ownerOf(parseAddress(from).split("@")[1] ?? "");
  let found: LinkHosts = "none";
  for (const host of hosts) {
    if (host === null || own === "" || ownerOf(host) !== own) return "foreign";
    if (USER_CONTENT_HOSTS.has(host.toLowerCase())) return "foreign";
    found = "own";
  }
  return found;
}

/** "own" and "none" may clear a mail, so anything unreadable is "foreign". */
export function linkHostsOf(from: string, text: string): LinkHosts {
  return judgeHosts(from, hostsIn(text));
}

const HTML_LINK_RE =
  /(?:^|[\s"'/])(?:xlink:)?(?:href|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
/** A page that moves on by itself, or a second document inside this one. */
const HTML_MOVES_RE = /<(?:base|iframe|frame|object|embed)\b|http-equiv\s*=\s*["']?\s*refresh/i;
const ENTITIES: Readonly<Record<string, string>> = {
  ...{ amp: "&", colon: ":", sol: "/", bsol: "\\", period: ".", quest: "?", equals: "=" },
  ...{ num: "#", commat: "@", percnt: "%", tab: "", newline: "", quot: '"', apos: "'" },
};

function unescapeHtml(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,10}));?/gi,
    (all, hex, dec, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    },
  );
}

/** HTML past this is not read, so it counts as leading elsewhere. */
const MAX_HTML_CHARS = 500_000;

function* hostsInHtml(html: string): Generator<string | null> {
  if (html.length > MAX_HTML_CHARS) yield null;
  if (HTML_MOVES_RE.test(html)) yield null;
  let links = 0;
  for (const m of html.matchAll(HTML_LINK_RE)) {
    if (++links > MAX_LINKS) yield null;
    // Browsers drop these inside an address before they read it.
    const link = unescapeHtml(m[1] ?? m[2] ?? m[3] ?? "")
      .replace(/[\t\n\r]/g, "")
      .trim();
    // An empty link, or a place in this mail.
    if (link === "" || link.startsWith("#")) continue;
    const mailto = /^mailto:[^?]*@([a-z0-9.-]+)(?:\?|$)/i.exec(link);
    if (mailto) yield mailto[1];
    else if (/^(?:https?:)?\/\//i.test(link)) {
      yield* hostsIn(link.startsWith("//") ? `https:${link}` : link);
    } else yield null;
  }
}

/**
 * linkHostsOf for the HTML part: every address a click can reach, also behind a
 * word, a button or a picture. Pictures and style sheets that only load are not
 * places the reader is sent to.
 */
export function htmlLinkHostsOf(from: string, html: string): LinkHosts {
  return judgeHosts(from, hostsInHtml(html));
}

/** Both parts of a mail: "own" only when neither leads elsewhere. */
export function mailLinkHosts(mail: { from: string; body: string; htmlBody?: string }): LinkHosts {
  const found = [
    linkHostsOf(mail.from, mail.body),
    htmlLinkHostsOf(mail.from, mail.htmlBody ?? ""),
  ];
  if (found.includes("foreign")) return "foreign";
  return found.includes("own") ? "own" : "none";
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

const CALL_RE =
  /\b(?:call|phone|dial|ring|hotline|help ?line|toll[- ]free)\b|전화|통화|연락|고객 ?센터|콜 ?센터|致电|致電|拨打|撥打|来电|來電|电话|電話|热线|熱線/gi;
/** "+1 (888) 555-0143", "1588-0000", "400-820-0000": seven digits or more, as numbers are written. */
const PHONE_RE = /(?<![\d.,-])\+?\(?\d{1,4}\)?(?:[ .\-–]?\(?\d{2,4}\)?){1,4}(?![\d.,]\d|\d)/g;
const MIN_PHONE_DIGITS = 7;
const CALL_WINDOW = 80;

/**
 * "If you did not authorise this, call +1 …". A genuine service passes on what a
 * stranger wrote into an invoice or a request, and there the number is the trap:
 * the mail proves its sender, not the number.
 */
export function asksToCall(text: string): boolean {
  return [...text.matchAll(CALL_RE)].some((m) => {
    const at = m.index ?? 0;
    const around = text.slice(Math.max(0, at - CALL_WINDOW), at + CALL_WINDOW);
    return [...around.matchAll(PHONE_RE)].some(
      ([number]) => number.replace(/\D/g, "").length >= MIN_PHONE_DIGITS,
    );
  });
}
