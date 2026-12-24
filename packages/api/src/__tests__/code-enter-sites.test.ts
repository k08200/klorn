/** Where a sign-in code may be typed without asking (CODE_ENTER, notify/code-enter-sites.ts). */
import { describe, expect, it, vi } from "vitest";
import {
  CODE_ENTER_ALIASES,
  codeEnterSites,
  noteCodeEnterMismatch,
  registrableDomain,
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
  it("answers the sender's own domain", () => {
    expect(from("Example <no-reply@mail.example.co.kr>")).toEqual(["example.co.kr"]);
  });

  it("takes the address, never the display name", () => {
    expect(from('"login@github.com" <x@evil.com>')).toEqual(["evil.com"]);
  });

  it.each([
    ["a personal mailbox", "Google <someone@gmail.com>"],
    ["a mailbox provider that sends its own codes", "someone@naver.com"],
    ["two senders", "a@example.com, b@example.org"],
    ["no address", "Example"],
    ["an address literal", "a@[127.0.0.1]"],
    ["an unknown ending", "a@example.test"],
  ])("proves no site: %s", (_name, header) => {
    expect(from(header)).toEqual([]);
  });

  it("trusts no From the receiving server called forged; an unknown verdict still counts", () => {
    expect(from("a@github.com", false)).toEqual([]);
    expect(from("a@github.com", null)).toEqual(["github.com"]);
  });

  it("adds the reviewed aliases, for the exact sender domain only", () => {
    expect(from("security@facebookmail.com")).toEqual(["facebookmail.com", "facebook.com"]);
    expect(from("a@accountprotection.microsoft.com")).toEqual([
      "microsoft.com",
      "account.live.com",
      "login.live.com",
      "login.microsoftonline.com",
    ]);
    expect(from("a@facebookmail.com.evil.com")).toEqual(["evil.com"]);
  });
});

describe("the alias list", () => {
  it("names one entry per registrable sender, own hosts and an https proof", () => {
    const senders = CODE_ENTER_ALIASES.map((entry) => entry.sender);
    expect(new Set(senders).size).toBe(senders.length);
    for (const { sender, sites, confirmedAt } of CODE_ENTER_ALIASES) {
      expect(registrableDomain(sender)).toBe(sender);
      expect(sites.length).toBeGreaterThan(0);
      for (const site of sites) {
        // Never a public suffix: every stranger under it would match.
        expect(registrableDomain(site), site).not.toBeNull();
        expect(site).toMatch(/^[a-z0-9.-]+$/);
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
