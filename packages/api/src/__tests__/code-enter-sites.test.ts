/** Where a sign-in code may be typed without asking (CODE_ENTER, notify/code-enter-sites.ts). */
import { describe, expect, it, vi } from "vitest";
import { gmailDmarcPass } from "../mail/gmail-fetch.js";
import {
  codeEnterSites,
  noteCodeEnterMismatch,
  registrableDomain,
  SIGN_IN_HOSTS,
} from "../notify/code-enter-sites.js";

const from = (address: string, dmarcPass: boolean | null = true) =>
  codeEnterSites({ from: address, dmarcPass });

describe("registrableDomain", () => {
  it.each([
    ["mail.example.co.kr", "example.co.kr"],
    ["mail.example.or.kr", "example.or.kr"],
    ["mail.example.go.kr", "example.go.kr"],
    ["mail.example.pe.kr", "example.pe.kr"],
    ["ACCOUNTS.Example.com.", "example.com"],
    ["example.co.kr.evil.com", "evil.com"],
    // Korean names, in the ASCII form a browser's address has.
    ["mail.회사.한국", "xn--vf4b131b.xn--3e0b707e"],
    ["mail.예시.co.kr", "xn--vv4b11d.co.kr"],
    ["mail.xn--vv4b11d.co.kr", "xn--vv4b11d.co.kr"],
    // One owner per name under a shared host.
    ["a.shop.vercel.app", "shop.vercel.app"],
    ["someone.github.io", "someone.github.io"],
  ])("%s → %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });

  it.each([
    "co.kr",
    "한국",
    "vercel.app",
    "github.io",
    "localhost",
    "example.test",
    "127.0.0.1",
    "[::1]",
    "",
  ])("%s has no owner", (host) => {
    expect(registrableDomain(host)).toBeNull();
  });
});

describe("codeEnterSites", () => {
  const UNPROVEN = { sender: null, hosts: [] };

  it("names the sender's domain but no host of a sender that was not reviewed", () => {
    expect(from("Example <no-reply@mail.example.co.kr>")).toEqual({
      sender: "example.co.kr",
      hosts: [],
    });
  });

  it("never lists a domain's bare or www host, reviewed or not", () => {
    const senders = ["github.com", "example.com", ...SIGN_IN_HOSTS.map((entry) => entry.sender)];
    for (const sender of senders) {
      const { hosts } = from(`no-reply@${sender}`);
      expect(hosts).not.toContain(sender);
      expect(hosts).not.toContain(`www.${sender}`);
    }
  });

  it("takes the address, never the display name", () => {
    expect(from('"login@github.com" <x@evil.com>').sender).toBe("evil.com");
  });

  // Anyone can publish a page on these, under the company's own domain.
  it.each([
    ["google.com", "a.b.sites.google.com"],
    ["google.com", "sites.google.com"],
    ["google.com", "docs.google.com"],
    ["google.com", "script.google.com"],
    ["weebly.com", "x.weebly.com"],
    ["zendesk.com", "foo.zendesk.com"],
    ["typeform.com", "x.typeform.com"],
    ["godaddysites.com", "x.godaddysites.com"],
    ["glitch.me", "x.glitch.me"],
    ["glitch.com", "x.glitch.me"],
    ["sharepoint.com", "x.sharepoint.com"],
    ["microsoft.com", "x.sharepoint.com"],
    ["office.com", "forms.office.com"],
    ["microsoft.com", "forms.office.com"],
    ["anthropic.com", "claude.ai"],
  ])("a code from %s is never typed into %s without a question", (sender, host) => {
    expect(from(`no-reply@${sender}`).hosts).not.toContain(host);
    expect(from(`no-reply@accounts.${sender}`).hosts).not.toContain(host);
  });

  it.each([
    ["a personal mailbox", "Google <someone@gmail.com>"],
    ["a mailbox provider that sends its own codes", "someone@naver.com"],
    ["two senders", "a@example.com, b@example.org"],
    ["no address", "Example"],
    ["an address literal", "a@[127.0.0.1]"],
    ["an unknown ending", "a@example.test"],
  ])("proves no site: %s", (_name, header) => {
    expect(from(header)).toEqual(UNPROVEN);
  });

  it("trusts a From only with a DMARC pass: failed and unknown (Outlook, IMAP) prove no site", () => {
    expect(from("a@github.com", true).sender).toBe("github.com");
    expect(from("a@github.com", false)).toEqual(UNPROVEN);
    expect(from("a@github.com", null)).toEqual(UNPROVEN);
  });

  it("proves no site for a mail that brings its own Authentication-Results", () => {
    const header = (name: string, value: string) => ({ name, value });
    const mx = header(
      "Received",
      "from mail.example.com (mail.example.com. [192.0.2.10]) by mx.google.com with ESMTPS id 1",
    );
    const read = (...headers: { name: string; value: string }[]) =>
      codeEnterSites({
        from: "GitHub <noreply@github.com>",
        dmarcPass: gmailDmarcPass([...headers, header("From", "GitHub <noreply@github.com>")]),
      });
    const sites = (...results: string[]) =>
      read(mx, ...results.map((value) => header("Authentication-Results", value)));
    const forged = "mx.google.com; dmarc=pass (p=REJECT) header.from=github.com";
    const failed =
      "mx.google.com; spf=pass smtp.mailfrom=x@evil.com; dmarc=fail header.from=github.com";
    // Gmail's own verdict comes first, the sender's copy below it.
    expect(sites(failed, forged)).toEqual(UNPROVEN);
    expect(sites("mx.google.com; spf=pass smtp.mailfrom=x@evil.com", forged)).toEqual(UNPROVEN);
    // Another server's name on it.
    expect(sites("evil.example; dmarc=pass header.from=github.com")).toEqual(UNPROVEN);
    // Not where Gmail's delivery writes its verdict.
    expect(read(header("Authentication-Results", forged))).toEqual(UNPROVEN);
    expect(read(header("Authentication-Results", forged), mx)).toEqual(UNPROVEN);
    // The same verdict, written by Gmail on delivery.
    expect(sites(forged).sender).toBe("github.com");
  });

  it("answers the reviewed sign-in hosts, for the exact sender domain only", () => {
    expect(from("a@accounts.google.com")).toEqual({
      sender: "google.com",
      hosts: ["accounts.google.com"],
    });
    expect(from("a@google.com.evil.com")).toEqual({ sender: "evil.com", hosts: [] });
  });
});

describe("the sign-in host list", () => {
  it("names one entry per registrable sender, plain hosts and an https proof", () => {
    const senders = SIGN_IN_HOSTS.map((entry) => entry.sender);
    expect(new Set(senders).size).toBe(senders.length);
    for (const { sender, hosts, confirmedAt } of SIGN_IN_HOSTS) {
      expect(registrableDomain(sender)).toBe(sender);
      expect(hosts.length).toBeGreaterThan(0);
      for (const host of hosts) {
        expect(registrableDomain(host), host).not.toBeNull();
        expect(host).toMatch(/^[a-z0-9.-]+$/);
        // Those two always ask.
        expect([sender, `www.${sender}`]).not.toContain(host);
      }
      expect(confirmedAt.length).toBeGreaterThan(0);
      for (const page of confirmedAt) expect(new URL(page).protocol).toBe("https:");
    }
  });
});

it("logs a mismatch as a count and nothing else", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    noteCodeEnterMismatch();
    noteCodeEnterMismatch();
    expect(log.mock.calls).toEqual([
      ["[CODE_ENTER] site mismatches since start: 1"],
      ["[CODE_ENTER] site mismatches since start: 2"],
    ]);
  } finally {
    log.mockRestore();
  }
});
