import { describe, expect, it } from "vitest";
import { safeMeetingHref } from "./meeting-link";

describe("safeMeetingHref", () => {
  it("passes an absolute https meeting URL", () => {
    expect(safeMeetingHref("https://meet.google.com/abc-defg-hij")).toBe(
      "https://meet.google.com/abc-defg-hij",
    );
    expect(safeMeetingHref("https://acme.zoom.us/j/123?pwd=x")).toBe(
      "https://acme.zoom.us/j/123?pwd=x",
    );
  });

  it("refuses every other scheme", () => {
    for (const raw of [
      "http://meet.google.com/abc",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "zoommtg://zoom.us/join?confno=1",
      "msteams://teams.microsoft.com/l/meetup-join/x",
      "intent://meet.google.com#Intent;scheme=https;end",
    ]) {
      expect(safeMeetingHref(raw)).toBeNull();
    }
  });

  it("refuses userinfo, which hides the real host", () => {
    expect(safeMeetingHref("https://meet.google.com@evil.example/abc")).toBeNull();
    expect(safeMeetingHref("https://user:pass@meet.google.com/abc")).toBeNull();
  });

  it("refuses whitespace and control characters instead of repairing them", () => {
    expect(safeMeetingHref(" https://meet.google.com/abc")).toBeNull();
    expect(safeMeetingHref("https://meet.google.com/abc\n")).toBeNull();
    expect(safeMeetingHref("https://meet.goo\tgle.com/abc")).toBeNull();
    expect(safeMeetingHref("https://meet.google.com/\u007fabc")).toBeNull();
  });

  it("refuses empty, relative and unparsable input", () => {
    expect(safeMeetingHref(null)).toBeNull();
    expect(safeMeetingHref(undefined)).toBeNull();
    expect(safeMeetingHref("")).toBeNull();
    expect(safeMeetingHref("/join/abc")).toBeNull();
    expect(safeMeetingHref("meet.google.com/abc")).toBeNull();
    expect(safeMeetingHref("https://")).toBeNull();
  });
});
