/**
 * Which hosts a sign-in code may be typed into (CODE_ENTER,
 * routes/notifications.ts). The desktop app types the code by itself only when
 * the page's host EQUALS one of these names. Never "ends with": strangers
 * publish pages under many companies' domains (sites.google.com, a shop's or a
 * help desk's subdomain). For every other host under the sender's domain, and
 * with an empty list, it asks the user first. The page's address never comes
 * here.
 *
 * Stated limit: a page a user publishes by path on a listed host itself
 * (github.com/…, notion.so/…) has the same host and is not told apart.
 */

import { domainToASCII } from "node:url";
import type { CodeEnterResponse } from "@klorn/contract";
import { parse } from "tldts";
import { PUBLIC_MAIL_DOMAINS } from "../mail/company-domains.js";
import { PUBLIC_EMAIL_DOMAINS } from "../mail/public-mail-domains.js";
import { isPublicMailboxDomain } from "../mail/public-mailbox-domains.js";
import { parseSingleAddress } from "../mail/single-address.js";

export interface SignInHosts {
  /** The registrable domain the code mail comes from. */
  sender: string;
  /** Exact hosts that ask for the code, beyond the domain itself and its "www.". */
  hosts: readonly string[];
  /** The company's own pages that show the hosts. */
  confirmedAt: readonly string[];
}

/**
 * Companies whose sign-in page has a host of its own. A wrong entry lets a code
 * be typed into someone else's page: add one only with the company's own page
 * as the proof, never from memory or a blog, and never a host where users
 * publish anything.
 */
export const SIGN_IN_HOSTS: readonly SignInHosts[] = [
  {
    sender: "google.com",
    hosts: ["accounts.google.com"],
    confirmedAt: ["https://support.google.com/accounts/answer/7299973"],
  },
  {
    sender: "apple.com",
    hosts: ["account.apple.com"],
    confirmedAt: ["https://support.apple.com/en-us/102529"],
  },
  {
    sender: "openai.com",
    hosts: ["auth.openai.com"],
    confirmedAt: [
      "https://help.openai.com/en/articles/9889414",
      "https://developers.openai.com/siwc/website",
    ],
  },
  {
    // The Console. claude.ai is left out: users publish pages there.
    sender: "anthropic.com",
    hosts: ["platform.claude.com"],
    confirmedAt: ["https://support.claude.com/en/articles/13371040"],
  },
  {
    sender: "atlassian.com",
    hosts: ["id.atlassian.com"],
    confirmedAt: [
      "https://support.atlassian.com/atlassian-account/docs/log-in-to-your-atlassian-account/",
    ],
  },
  {
    sender: "shopify.com",
    hosts: ["accounts.shopify.com"],
    confirmedAt: [
      "https://help.shopify.com/en/manual/your-account/logging-in/troubleshooting-login",
    ],
  },
  {
    sender: "cloudflare.com",
    hosts: ["dash.cloudflare.com"],
    confirmedAt: [
      "https://developers.cloudflare.com/fundamentals/user-profiles/multi-factor-email-authentication/",
    ],
  },
  {
    // Coupang's own order page sends a signed-out visitor there.
    sender: "coupang.com",
    hosts: ["login.coupang.com"],
    confirmedAt: ["https://my.coupang.com/purchase/list"],
  },
  {
    // accountprotection.microsoft.com
    sender: "microsoft.com",
    hosts: ["account.live.com", "login.live.com", "login.microsoftonline.com"],
    confirmedAt: [
      "https://support.microsoft.com/en-us/help/10636/microsoft-account-trust-email-from-account-team",
      "https://learn.microsoft.com/en-us/microsoft-365/enterprise/urls-and-ip-address-ranges",
    ],
  },
];

/**
 * The part of a host one owner registers ("mail.example.co.kr" →
 * "example.co.kr"), by the public suffix list, in the ASCII form browsers use.
 * The list's private section counts too: two sites under vercel.app are two
 * owners. Null for a suffix itself, an IP address or an unknown ending.
 */
export function registrableDomain(host: string): string | null {
  const { domain, isIcann, isPrivate } = parse(host, { allowPrivateDomains: true });
  if (!domain || !(isIcann || isPrivate)) return null;
  return domainToASCII(domain) || null;
}

const UNPROVEN: CodeEnterResponse = { sender: null, hosts: [] };

/** The answer for one mail. No sender = it proves no site, so the app asks. */
export function codeEnterSites(mail: {
  from: string;
  dmarcPass: boolean | null;
}): CodeEnterResponse {
  // The From decides where the code goes, so only a verdict that passed counts.
  // Outlook and IMAP mail (iCloud, Naver) has none: the app asks each time.
  if (mail.dmarcPass !== true) return UNPROVEN;
  const address = parseSingleAddress(mail.from);
  if (!address) return UNPROVEN;
  const sender = registrableDomain(address.slice(address.lastIndexOf("@") + 1));
  if (!sender) return UNPROVEN;
  // Anyone can mail from these, so the domain says nothing about the site.
  if (
    isPublicMailboxDomain(sender) ||
    PUBLIC_MAIL_DOMAINS.has(sender) ||
    PUBLIC_EMAIL_DOMAINS.has(sender)
  ) {
    return UNPROVEN;
  }
  const listed = SIGN_IN_HOSTS.find((entry) => entry.sender === sender);
  return { sender, hosts: [sender, `www.${sender}`, ...(listed?.hosts ?? [])] };
}

let mismatches = 0;

/** An app refused to type because the page was another site. Only the count is kept or logged. */
export function noteCodeEnterMismatch(): void {
  mismatches += 1;
  console.log(`[CODE_ENTER] site mismatches since start: ${mismatches}`);
}
