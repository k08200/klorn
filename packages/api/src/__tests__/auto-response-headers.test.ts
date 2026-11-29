/**
 * RFC 3834 signals on a received mail (epic #1844, PR1b): what an unattended
 * reply must never answer. The headers are captured at ingest, as received,
 * so the rule below can change without re-reading any mailbox; a row with
 * nothing captured is unknown, and the guards treat unknown as "do not reply".
 */

import { describe, expect, it } from "vitest";
import {
  AUTO_RESPONSE_HEADER_MAX_CHARS,
  type AutoResponseHeaders,
  forbidsAutoResponse,
  parseStoredAutoResponseHeaders,
  readAutoResponseHeaders,
} from "../mail/auto-response-headers.js";

const none: AutoResponseHeaders = {
  autoSubmitted: null,
  precedence: null,
  listId: null,
  xAutoreply: null,
  xAutorespond: null,
  xAutoResponseSuppress: null,
};
const withHeader = (over: Partial<AutoResponseHeaders>): AutoResponseHeaders => ({
  ...none,
  ...over,
});

describe("readAutoResponseHeaders", () => {
  it("reads the six headers by name, case-insensitively, null when absent", () => {
    const headers: Record<string, string> = {
      "auto-submitted": "auto-replied",
      precedence: "bulk",
      "x-auto-response-suppress": "OOF, AutoReply",
    };
    const got = readAutoResponseHeaders((name) => headers[name.toLowerCase()] ?? null);
    expect(got).toEqual({
      autoSubmitted: "auto-replied",
      precedence: "bulk",
      listId: null,
      xAutoreply: null,
      xAutorespond: null,
      xAutoResponseSuppress: "OOF, AutoReply",
    });
  });

  it("caps every value and treats an empty value as absent", () => {
    const long = "x".repeat(AUTO_RESPONSE_HEADER_MAX_CHARS + 50);
    const got = readAutoResponseHeaders((name) =>
      name === "List-Id" ? long : name === "Precedence" ? "" : null,
    );
    expect(got.listId).toHaveLength(AUTO_RESPONSE_HEADER_MAX_CHARS);
    expect(got.precedence).toBeNull();
  });
});

describe("forbidsAutoResponse", () => {
  it("allows ordinary person-to-person mail", () => {
    expect(forbidsAutoResponse(none)).toBe(false);
    expect(forbidsAutoResponse(withHeader({ precedence: "first-class" }))).toBe(false);
  });

  it("forbids any Auto-Submitted value except no (RFC 3834 §2)", () => {
    for (const value of ["auto-replied", "auto-generated", "Auto-Notified; owner=x", "weird"]) {
      expect(forbidsAutoResponse(withHeader({ autoSubmitted: value })), value).toBe(true);
    }
    for (const value of ["no", "No", " no ; (comment)"]) {
      expect(forbidsAutoResponse(withHeader({ autoSubmitted: value })), value).toBe(false);
    }
  });

  it("forbids list and bulk mail: List-Id, or Precedence bulk/list/junk/auto_reply", () => {
    expect(forbidsAutoResponse(withHeader({ listId: "<team.example.com>" }))).toBe(true);
    for (const value of ["bulk", "LIST", "junk", "auto_reply"]) {
      expect(forbidsAutoResponse(withHeader({ precedence: value })), value).toBe(true);
    }
  });

  it("forbids mail another responder already marked as automatic", () => {
    expect(forbidsAutoResponse(withHeader({ xAutoreply: "yes" }))).toBe(true);
    expect(forbidsAutoResponse(withHeader({ xAutorespond: "1" }))).toBe(true);
  });

  it("judges every value of a repeated header: one forbidding value is enough", () => {
    // A relay or responder that appends its own marker after the original's.
    expect(forbidsAutoResponse(withHeader({ autoSubmitted: "no\nauto-replied" }))).toBe(true);
    expect(forbidsAutoResponse(withHeader({ precedence: "first-class\nbulk" }))).toBe(true);
    expect(forbidsAutoResponse(withHeader({ xAutoResponseSuppress: "DR\nOOF" }))).toBe(true);
    expect(forbidsAutoResponse(withHeader({ autoSubmitted: "no\nNo" }))).toBe(false);
  });

  it("treats a present but blank marker as machine mail, not as absent", () => {
    expect(forbidsAutoResponse(withHeader({ autoSubmitted: "   " }))).toBe(true);
    expect(forbidsAutoResponse(withHeader({ listId: " " }))).toBe(true);
    expect(forbidsAutoResponse(withHeader({ xAutoreply: " " }))).toBe(true);
  });

  it("honours a sender's X-Auto-Response-Suppress for auto-replies, not for receipts", () => {
    for (const value of ["All", "OOF", "dr, AutoReply", " oof "]) {
      expect(forbidsAutoResponse(withHeader({ xAutoResponseSuppress: value })), value).toBe(true);
    }
    expect(forbidsAutoResponse(withHeader({ xAutoResponseSuppress: "DR, RN, NRN" }))).toBe(false);
  });
});

describe("parseStoredAutoResponseHeaders", () => {
  it("returns the captured headers when the stored value has every field", () => {
    const stored = withHeader({ autoSubmitted: "auto-replied" });
    expect(parseStoredAutoResponseHeaders(stored)).toEqual(stored);
  });

  it("is null (unknown) for nothing captured or anything malformed", () => {
    const { xAutoResponseSuppress: _dropped, ...missingField } = none;
    for (const value of [
      null,
      undefined,
      "auto-replied",
      [],
      {},
      missingField,
      { ...none, listId: 42 },
    ]) {
      expect(parseStoredAutoResponseHeaders(value)).toBeNull();
    }
  });
});
