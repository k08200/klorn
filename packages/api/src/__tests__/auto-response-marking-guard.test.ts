/**
 * Every mailbox that can send must either put the RFC 3834 marking on an
 * unattended reply or refuse it (epic #1844, PR1b). A provider that silently
 * drops `SendMailOptions.autoSubmitted` would send an automatic reply that
 * looks hand-written to the other side's responder, which is how reply loops
 * start. The behaviour is tested per provider (outbound-message,
 * gmail-draft-reply-headers, imap-send-wire, outlook-provider-actions); this
 * pins that no send implementation is added without deciding.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const providersDir = join(srcDir, "mail", "providers");
const read = (path: string) => readFileSync(join(srcDir, path), "utf8");

/** Each send implementation, and how it handles the marking. */
const SEND_IMPLEMENTATIONS: Record<string, { file: string; handles: RegExp }> = {
  "google.ts": {
    // Delegates the options whole to gmail.ts, which writes the marking.
    file: "mail/gmail.ts",
    handles: /autoSubmitted: options\?\.autoSubmitted/,
  },
  "imap-send.ts": {
    file: "mail/providers/imap-send.ts",
    handles: /autoSubmitted: options\?\.autoSubmitted/,
  },
  "outlook.ts": {
    // Graph's JSON send cannot carry the header: refuses.
    file: "mail/providers/outlook.ts",
    handles: /if \(options\?\.autoSubmitted\) \{\s*return \{\s*unsupported: true/,
  },
  "unsupported.ts": {
    // Refuses every send.
    file: "mail/providers/unsupported.ts",
    handles: /sendEmail: async \(\) => refuse\(/,
  },
};

describe("unattended-reply marking across mail providers", () => {
  it("knows every provider file that implements sendEmail", () => {
    const implementers = readdirSync(providersDir)
      .filter((name) => name.endsWith(".ts"))
      .filter((name) =>
        /\bsendEmail:\s*(async\s*)?\(/.test(readFileSync(join(providersDir, name), "utf8")),
      )
      .sort();
    expect(implementers).toEqual(Object.keys(SEND_IMPLEMENTATIONS).sort());
  });

  for (const [provider, { file, handles }] of Object.entries(SEND_IMPLEMENTATIONS)) {
    it(`${provider} marks or refuses an unattended reply`, () => {
      expect(read(file)).toMatch(handles);
    });
  }

  it("google.ts hands the caller's options to gmail.ts unchanged", () => {
    expect(read("mail/providers/google.ts")).toMatch(
      /sendEmail: \(userId, to, subject, body, attachments = \[\], options\) =>\s*sendEmail\(userId, to, subject, body, attachments, options\)/,
    );
  });
});
