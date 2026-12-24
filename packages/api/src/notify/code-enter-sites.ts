/**
 * Which sites a sign-in code may be typed into (CODE_ENTER,
 * routes/notifications.ts). The desktop app types the code by itself only when
 * the page's host is one of these names or ends with "." and one of them; with
 * an empty list it asks the user first. The page's address never comes here.
 */

import { domainToASCII } from "node:url";
import { parse } from "tldts";
import { PUBLIC_MAIL_DOMAINS } from "../mail/company-domains.js";
import { PUBLIC_EMAIL_DOMAINS } from "../mail/public-mail-domains.js";
import { isPublicMailboxDomain } from "../mail/public-mailbox-domains.js";
import { parseSingleAddress } from "../mail/single-address.js";

export interface CodeEnterAlias {
  /** The registrable domain the code mail comes from. */
  sender: string;
  /** Hosts of the same company that ask for the code. Name the narrowest host. */
  sites: readonly string[];
  /** The company's own pages that show both names. */
  confirmedAt: readonly string[];
}

/**
 * Companies whose code mail comes from another domain than their sign-in page.
 * A wrong entry lets a code be typed into someone else's site: add one only
 * with the company's own page as the proof, never from memory or a blog.
 */
export const CODE_ENTER_ALIASES: readonly CodeEnterAlias[] = [
  {
    sender: "facebookmail.com",
    sites: ["facebook.com"],
    confirmedAt: ["https://www.meta.com/help/policies/safety/avoid-scammers/"],
  },
  {
    // accountprotection.microsoft.com
    sender: "microsoft.com",
    sites: ["account.live.com", "login.live.com", "login.microsoftonline.com"],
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

/** The hosts for one mail. Empty = the sender proves no site, so the app asks. */
export function codeEnterSites(mail: { from: string; dmarcPass: boolean | null }): string[] {
  // The receiving server said this From is forged.
  if (mail.dmarcPass === false) return [];
  const address = parseSingleAddress(mail.from);
  if (!address) return [];
  const domain = registrableDomain(address.slice(address.lastIndexOf("@") + 1));
  if (!domain) return [];
  // Anyone can mail from these, so the domain says nothing about the site.
  if (
    isPublicMailboxDomain(domain) ||
    PUBLIC_MAIL_DOMAINS.has(domain) ||
    PUBLIC_EMAIL_DOMAINS.has(domain)
  ) {
    return [];
  }
  const alias = CODE_ENTER_ALIASES.find((entry) => entry.sender === domain);
  return [domain, ...(alias?.sites ?? [])];
}

let mismatches = 0;

/** An app refused to type because the page was another site. Only the count is kept or logged. */
export function noteCodeEnterMismatch(): void {
  mismatches += 1;
  console.log(`[CODE_ENTER] site mismatches since start: ${mismatches}`);
}
