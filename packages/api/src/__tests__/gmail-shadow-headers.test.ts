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
  const received = (v: string) => ({ name: "Received", value: v });
  // The top of a mail Gmail took in itself: its internal hop, then its MX.
  const internal = received(
    "by 2002:a05:7300:1234:b0:123:4567:89ab with SMTP id a1csp1;\r\n        Thu, 24 Dec 2026 10:00:01 -0800 (PST)",
  );
  const mx = received(
    "from mail.acme.com (mail.acme.com. [192.0.2.10])\r\n        by mx.google.com with ESMTPS id b2si1.2026.12.24\r\n        for <me@example.com>\r\n        (version=TLS1_3 cipher=TLS_AES_256_GCM_SHA384 bits=256/256);\r\n        Thu, 24 Dec 2026 10:00:00 -0800 (PST)",
  );
  const delivered = [internal, mx];

  it("trusts Gmail's own verdict for the From domain", () => {
    expect(gmailDmarcPass([...delivered, ar(google), from])).toBe(true);
    // Hops the sender's side added sit below Gmail's and do not count.
    const below = received("from laptop (unknown [198.51.100.7]) by mail.acme.com with ESMTPSA");
    expect(gmailDmarcPass([...delivered, ar(google), below, from])).toBe(true);
  });

  it("has no verdict for a pass outside Gmail's own delivery order", () => {
    const other = received(
      "from mail.acme.com (mail.acme.com [192.0.2.10]) by mx.example.net with ESMTPS id 1",
    );
    expect(gmailDmarcPass([ar(google), from])).toBeNull();
    expect(gmailDmarcPass([internal, ar(google), from])).toBeNull();
    expect(gmailDmarcPass([ar(google), ...delivered, from])).toBeNull();
    expect(gmailDmarcPass([other, ar(google), from])).toBeNull();
    expect(gmailDmarcPass([other, ...delivered, ar(google), from])).toBeNull();
    expect(gmailDmarcPass([internal, other, mx, ar(google), from])).toBeNull();
    expect(gmailDmarcPass([...delivered, other, ar(google), from])).toBeNull();
  });

  it("does not read a server name out of text the sending server chose", () => {
    for (const hop of [
      "from by mx.google.com with (x) by mx.example.net with ESMTPS id 1",
      "from a (helo=by mx.google.com with SMTP) by mx.example.net with ESMTPS id 1",
      "from a by mx.example.net with ESMTPS id 1 by mx.google.com with SMTP",
      "from a by mx.google.com.example.net with ESMTPS id 1",
    ]) {
      expect(gmailDmarcPass([internal, received(hop), ar(google), from])).toBeNull();
    }
  });

  it("keeps a fail whatever the order", () => {
    expect(gmailDmarcPass([ar(google.replace("dmarc=pass", "dmarc=fail")), from])).toBe(false);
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
    expect(gmailDmarcPass([...delivered, ar(google), forged, from])).toBeNull();
    expect(gmailDmarcPass([...delivered, forged, ar(google), from])).toBeNull();
    // Any other authserv-id below Gmail's does not count against it.
    expect(gmailDmarcPass([...delivered, ar(google), ar("evil.example; dmarc=fail"), from])).toBe(
      true,
    );
  });

  it("has no verdict for a From header longer than the parsed limit", () => {
    const long = { name: "From", value: `${"x".repeat(600)} <kim@acme.com>` };
    expect(gmailDmarcPass([...delivered, ar(google), long])).toBeNull();
  });
});
