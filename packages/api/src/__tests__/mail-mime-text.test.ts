import { describe, expect, it } from "vitest";
import { parseMailQuery } from "../mail/mail-local-search.js";
import {
  capText,
  decodeBytes,
  extractGmailText,
  normalizeWhitespace,
  storedBodyText,
} from "../mail/mime-text.js";

// The assistant's read_email / read_thread body extraction (mail/mime-text.ts):
// nested multipart, HTML-only mail, charsets and base64url must all come back as
// readable text — the old top-level text/plain lookup returned "" for them.

const b64url = (bytes: Buffer | string) =>
  (typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes).toString("base64url");

const leaf = (
  mimeType: string,
  data: Buffer | string,
  extraHeaders: Record<string, string> = {},
) => ({
  mimeType,
  headers: Object.entries(extraHeaders).map(([name, value]) => ({ name, value })),
  body: { data: b64url(data) },
});

describe("extractGmailText", () => {
  it("finds text/plain nested in mixed → alternative and prefers it over HTML", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            leaf("text/plain", "Hi Jun,\r\n\r\nThanks for applying to Acme.  We'd like to talk."),
            leaf("text/html", "<p>Hi Jun, <b>HTML</b> version</p>"),
          ],
        },
        {
          mimeType: "application/pdf",
          filename: "offer.pdf",
          headers: [{ name: "Content-Disposition", value: 'attachment; filename="offer.pdf"' }],
          body: { attachmentId: "att-1", size: 1000 },
        },
      ],
    };
    const out = extractGmailText(payload);
    expect(out.format).toBe("plain");
    expect(out.text).toBe("Hi Jun,\n\nThanks for applying to Acme. We'd like to talk.");
    expect(out.text).not.toContain("HTML version");
    expect(out.attachments).toEqual(["offer.pdf"]);
  });

  it("converts HTML-only mail to readable text (no script/style, links kept, entities decoded)", () => {
    const html = `<html><head><style>.x{color:red}</style><script>alert(1)</script></head>
      <body><div>Your application   to <b>Globex</b> &amp; partners</div>
      <p>Status: <a href="https://jobs.globex.com/status/42">view status</a></p>
      <p>Caf&eacute; &#8217;24&nbsp;team</p></body></html>`;
    const out = extractGmailText({
      mimeType: "multipart/related",
      parts: [leaf("text/html", html), { mimeType: "image/png", filename: "", body: {} }],
    });
    expect(out.format).toBe("html");
    expect(out.text).toContain("Your application to Globex & partners");
    expect(out.text).toContain("https://jobs.globex.com/status/42");
    expect(out.text).toContain("Café ’24 team");
    expect(out.text).not.toMatch(/alert|color:red|<\w/);
  });

  it("decodes a single-part HTML root body", () => {
    const out = extractGmailText(leaf("text/html", "<p>Only&nbsp;HTML</p>"));
    expect(out).toMatchObject({ text: "Only HTML", format: "html" });
  });

  it("honors the part charset (euc-kr, iso-8859-1) and base64url padding-free data", () => {
    const eucKr = Buffer.from([0xbe, 0xc8, 0xb3, 0xe7]); // "안녕" in EUC-KR
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in ISO-8859-1
    const out = extractGmailText({
      mimeType: "multipart/mixed",
      parts: [
        leaf("text/plain", eucKr, { "Content-Type": "text/plain; charset=EUC-KR" }),
        leaf("text/plain", latin1, { "Content-Type": 'text/plain; charset="iso-8859-1"' }),
      ],
    });
    expect(out.text).toBe("안녕\n\ncafé");
    // base64url uses - and _ and drops padding; "?>?>" → "Pz4_Pg" exercises both.
    const urlSafe = extractGmailText(leaf("text/plain", "?>?>"));
    expect(b64url("?>?>")).toMatch(/[-_]/);
    expect(urlSafe.text).toBe("?>?>");
  });

  it("falls back to UTF-8 for an unknown charset label", () => {
    expect(decodeBytes(Buffer.from("héllo", "utf8"), "x-made-up")).toBe("héllo");
  });

  it("does not read a text attachment as the body", () => {
    const out = extractGmailText({
      mimeType: "multipart/mixed",
      parts: [
        leaf("text/plain", "cover note"),
        { ...leaf("text/plain", "attached log contents"), filename: "log.txt" },
      ],
    });
    expect(out.text).toBe("cover note");
    expect(out.attachments).toEqual(["log.txt"]);
  });

  it("converts a text/plain part that is really HTML source", () => {
    const tagSoup =
      '<table><tr><td><div style="x">Verify</div></td></tr></table><p>your</p><span>identity</span>';
    const out = extractGmailText(leaf("text/plain", tagSoup));
    expect(out.text).not.toContain("<");
    expect(out.text).toContain("Verify");
  });

  it("stops at the depth limit instead of recursing without bound", () => {
    // biome-ignore lint/suspicious/noExplicitAny: building a deep fixture
    let part: any = leaf("text/plain", "deep");
    for (let i = 0; i < 40; i++) part = { mimeType: "multipart/mixed", parts: [part] };
    expect(extractGmailText(part)).toMatchObject({ text: "", format: "none" });
  });

  it("returns an empty result for a missing payload", () => {
    expect(extractGmailText(undefined)).toEqual({ text: "", format: "none", attachments: [] });
  });
});

describe("capText / normalizeWhitespace / storedBodyText", () => {
  it("caps long text with a truncated flag", () => {
    const long = "word ".repeat(1000);
    const out = capText(long, 100);
    expect(out.truncated).toBe(true);
    expect(out.text.length).toBeLessThan(120);
    expect(capText("short", 100)).toEqual({ text: "short", truncated: false });
  });

  it("collapses whitespace runs and blank lines", () => {
    expect(normalizeWhitespace("a \t  b\r\n\r\n\r\n\r\n  c  \n")).toBe("a b\n\nc");
  });

  it("uses the synced HTML when the plain body is empty", () => {
    expect(storedBodyText(null, "<p>Hello&nbsp;there</p>")).toEqual({
      text: "Hello there",
      format: "html",
    });
    expect(storedBodyText("plain body", "<p>x</p>")).toEqual({
      text: "plain body",
      format: "plain",
    });
    expect(storedBodyText(null, null)).toEqual({ text: "", format: "none" });
  });
});

describe("parseMailQuery (local-mirror search)", () => {
  const now = new Date("2026-12-14T00:00:00Z");

  it("defaults to the inbox with no query and searches everywhere with one", () => {
    expect(parseMailQuery(undefined, now).folder).toBe("inbox");
    expect(parseMailQuery("acme", now).folder).toBe("any");
  });

  it("reads operators, quoted phrases and relative dates", () => {
    const parsed = parseMailQuery(
      'from:recruit@acme.com to:me@naver.com subject:"next steps" is:unread newer_than:7d interview has:attachment',
      now,
    );
    expect(parsed.from).toEqual(["recruit@acme.com"]);
    expect(parsed.to).toEqual(["me@naver.com"]);
    expect(parsed.subject).toEqual(["next steps"]);
    expect(parsed.unread).toBe(true);
    expect(parsed.after?.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(parsed.text).toEqual(["interview"]);
    expect(parsed.ignored).toEqual(["has:attachment"]);
  });

  it("recognizes in:sent, absolute dates and OR", () => {
    const parsed = parseMailQuery("in:sent after:2026/11/01 before:2026-12-01 acme OR globex", now);
    expect(parsed.folder).toBe("sent");
    expect(parsed.after?.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(parsed.before?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(parsed.text).toEqual(["acme", "globex"]);
    expect(parsed.anyText).toBe(true);
  });
});
