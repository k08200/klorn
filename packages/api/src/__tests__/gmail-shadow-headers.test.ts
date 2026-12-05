import { describe, expect, it } from "vitest";
import { gmailDmarcPass, readShadowHeaders } from "../mail/gmail-fetch.js";

const h = (pairs: Record<string, string>) =>
  Object.entries(pairs).map(([name, value]) => ({ name, value }));

describe("readShadowHeaders", () => {
  it("reads list, precedence, auto-submitted and the raw Date header", () => {
    const r = readShadowHeaders(
      h({
        "List-Id": "<announce.example.com>",
        Precedence: "bulk",
        "Auto-Submitted": "auto-generated",
        Date: "Fri, 30 Oct 2026 09:12:00 +0900",
      }),
      { mimeType: "text/plain" },
    );
    expect(r).toEqual({
      listId: "<announce.example.com>",
      precedence: "bulk",
      autoSubmitted: "auto-generated",
      dateHeader: "Fri, 30 Oct 2026 09:12:00 +0900",
      hasCalendarInvite: false,
      dmarcPass: null,
      autoResponseHeaders: {
        autoSubmitted: "auto-generated",
        precedence: "bulk",
        listId: "<announce.example.com>",
        xAutoreply: null,
        xAutorespond: null,
        xAutoResponseSuppress: null,
      },
    });
  });

  it("keeps every value of a repeated RFC 3834 header, one per line", () => {
    const r = readShadowHeaders(
      [
        { name: "Auto-Submitted", value: "no" },
        { name: "auto-submitted", value: "auto-replied" },
      ],
      {},
    );
    expect(r.autoResponseHeaders?.autoSubmitted).toBe("no\nauto-replied");
    // The judge shadow keeps reading the first value, as before.
    expect(r.autoSubmitted).toBe("no");
  });

  it("captures the RFC 3834 headers for the unattended guards, even when all are absent", () => {
    const r = readShadowHeaders(h({ "X-Auto-Response-Suppress": "OOF", "x-autoreply": "yes" }), {});
    expect(r.autoResponseHeaders).toEqual({
      autoSubmitted: null,
      precedence: null,
      listId: null,
      xAutoreply: "yes",
      xAutorespond: null,
      xAutoResponseSuppress: "OOF",
    });
    // Captured-but-empty is NOT unknown: a Gmail row always has the object.
    expect(readShadowHeaders([], {}).autoResponseHeaders).toEqual({
      autoSubmitted: null,
      precedence: null,
      listId: null,
      xAutoreply: null,
      xAutorespond: null,
      xAutoResponseSuppress: null,
    });
  });

  it("returns nulls for absent headers and caps their length", () => {
    const r = readShadowHeaders(h({ "List-Id": "x".repeat(5000) }), {});
    expect(r.precedence).toBeNull();
    expect(r.dateHeader).toBeNull();
    expect(r.listId?.length).toBeLessThanOrEqual(500);
  });

  it("detects a calendar invite from a text/calendar part anywhere, with or without a filename", () => {
    const nested = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [{ mimeType: "text/plain" }, { mimeType: "text/calendar" }],
        },
      ],
    };
    expect(readShadowHeaders([], nested).hasCalendarInvite).toBe(true);
    expect(
      readShadowHeaders([], {
        mimeType: "multipart/mixed",
        parts: [{ mimeType: "application/octet-stream", filename: "invite.ICS" }],
      }).hasCalendarInvite,
    ).toBe(true);
    expect(readShadowHeaders([], { mimeType: "application/ics" }).hasCalendarInvite).toBe(true);
    expect(
      readShadowHeaders([], { mimeType: "multipart/mixed", parts: [{ mimeType: "text/html" }] })
        .hasCalendarInvite,
    ).toBe(false);
  });

  it("stops at the MIME depth limit", () => {
    let part: Record<string, unknown> = { mimeType: "text/calendar" };
    for (let i = 0; i < 30; i++) part = { mimeType: "multipart/mixed", parts: [part] };
    expect(readShadowHeaders([], part).hasCalendarInvite).toBe(false);
  });
});

describe("gmailDmarcPass", () => {
  const ar = (v: string) => ({ name: "Authentication-Results", value: v });
  const from = { name: "From", value: "Kim <kim@acme.com>" };
  const google =
    "mx.google.com;\r\n dkim=pass header.i=@acme.com;\r\n spf=pass smtp.mailfrom=kim@acme.com;\r\n dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=acme.com";

  it("trusts Gmail's own verdict for the From domain", () => {
    expect(gmailDmarcPass([ar(google), from])).toBe(true);
  });

  it("is false for a failed or misaligned verdict", () => {
    expect(gmailDmarcPass([ar(google.replace("dmarc=pass", "dmarc=fail")), from])).toBe(false);
    expect(
      gmailDmarcPass([ar(google.replace("header.from=acme.com", "header.from=evil.com")), from]),
    ).toBe(false);
  });

  it("cannot be fooled by dmarc text inside another method's value", () => {
    const smuggled =
      'mx.google.com; spf=pass smtp.mailfrom="a dmarc=pass header.from=evil.com"@evil.com; dmarc=fail (p=NONE) header.from=evil.com';
    expect(gmailDmarcPass([ar(smuggled), { name: "From", value: "x@evil.com" }])).toBe(false);
  });

  it("checks header.from against the From header's one parseable mailbox", () => {
    const ok = "mx.google.com; dmarc=pass (p=REJECT) header.from=evil.com";
    // The relationship snapshot keys this From on ceo@victim.com (same parser),
    // so a verdict for evil.com does not authenticate it.
    expect(
      gmailDmarcPass([ar(ok), { name: "From", value: "Boss <ceo@victim.com> evil@evil.com" }]),
    ).toBe(false);
    expect(gmailDmarcPass([ar(ok), { name: "From", value: "not an address" }])).toBeNull();
    expect(gmailDmarcPass([ar(ok), { name: "From", value: "Boss <ceo@victim.com>" }])).toBe(false);
  });

  it("ignores a sender-written header below Gmail's, and any other authserv-id", () => {
    const forged = ar("mx.google.com; dmarc=pass header.from=acme.com");
    expect(gmailDmarcPass([ar(google.replace("dmarc=pass", "dmarc=fail")), forged, from])).toBe(
      false,
    );
    expect(gmailDmarcPass([ar("evil.example; dmarc=pass header.from=acme.com"), from])).toBeNull();
    expect(gmailDmarcPass([from])).toBeNull();
  });

  // Mail that never crossed Gmail's MX (an API import) carries no Gmail
  // verdict, so a sender-written "mx.google.com" one would come first. A pass
  // is trusted only when it is the ONLY mx.google.com verdict; a fail stays a
  // fail (the v3 policy reads it as an authentication failure).
  it("does not trust a pass when another mx.google.com verdict is present", () => {
    const forged = ar("mx.google.com; dmarc=pass header.from=acme.com");
    expect(gmailDmarcPass([ar(google), forged, from])).toBeNull();
    expect(gmailDmarcPass([forged, ar(google), from])).toBeNull();
    // Any other authserv-id below Gmail's does not count against it.
    expect(gmailDmarcPass([ar(google), ar("evil.example; dmarc=fail"), from])).toBe(true);
  });

  it("has no verdict for a From header longer than the parsed limit", () => {
    const long = { name: "From", value: `${"x".repeat(600)} <kim@acme.com>` };
    expect(gmailDmarcPass([ar(google), long])).toBeNull();
  });
});
