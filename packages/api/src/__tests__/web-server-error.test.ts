// Pins packages/web/src/lib/server-error.ts. The web package has no unit-test
// runner (Playwright e2e only), so its pure helpers are exercised from here.
import { describe, expect, it } from "vitest";
import { serverErrorMessage } from "../../../web/src/lib/server-error";
import { sendFailure, writeFailure } from "../../../web/src/lib/write-failure";

const FALLBACK = "Could not draft a reply.";

describe("serverErrorMessage", () => {
  it("returns the server's error sentence from an apiFetch message", () => {
    const err = new Error(
      'API 429: {"error":"You\'ve used today\'s AI quota. It resets at 00:00 UTC."}',
    );
    expect(serverErrorMessage(err, FALLBACK)).toBe(
      "You've used today's AI quota. It resets at 00:00 UTC.",
    );
  });

  it("trims the error sentence", () => {
    const err = new Error('API 400: {"error":"  Bad request.  "}');
    expect(serverErrorMessage(err, FALLBACK)).toBe("Bad request.");
  });

  it.each([
    ["a string", "boom"],
    ["null", null],
    ["undefined", undefined],
    ["a number", 429],
  ])("returns the fallback for a non-Error value: %s", (_label, value) => {
    expect(serverErrorMessage(value, FALLBACK)).toBe(FALLBACK);
  });

  it.each([
    ["a network error", "fetch failed"],
    ["an HTML error page", "API 502: <html><body>Bad Gateway</body></html>"],
    ["an empty message", ""],
  ])("returns the fallback when there is no JSON body: %s", (_label, message) => {
    expect(serverErrorMessage(new Error(message), FALLBACK)).toBe(FALLBACK);
  });

  it.each([
    ["truncated JSON", 'API 500: {"error":'],
    ["trailing junk after the JSON", 'API 500: {"error":"Nope."} extra'],
    ["a bare brace", "API 500: {"],
  ])("returns the fallback for invalid JSON: %s", (_label, message) => {
    expect(serverErrorMessage(new Error(message), FALLBACK)).toBe(FALLBACK);
  });

  it("prefers error over message when both are strings", () => {
    const err = new Error('API 400: {"error":"From error.","message":"From message."}');
    expect(serverErrorMessage(err, FALLBACK)).toBe("From error.");
  });

  it("uses message when error is missing", () => {
    const err = new Error('API 400: {"message":"From message."}');
    expect(serverErrorMessage(err, FALLBACK)).toBe("From message.");
  });

  it("uses message when error is not a string", () => {
    const err = new Error('API 400: {"error":42,"message":"From message."}');
    expect(serverErrorMessage(err, FALLBACK)).toBe("From message.");
  });

  it.each([
    ["both non-string", '{"error":42,"message":true}'],
    ["neither field", '{"code":"quota_exceeded"}'],
    ["an empty object", "{}"],
  ])("returns the fallback when no usable sentence is present: %s", (_label, body) => {
    expect(serverErrorMessage(new Error(`API 400: ${body}`), FALLBACK)).toBe(FALLBACK);
  });

  it.each([
    ["empty error", '{"error":""}'],
    ["whitespace-only error", '{"error":"   "}'],
    ["whitespace-only message", '{"message":" \\n\\t "}'],
  ])("returns the fallback for a blank sentence: %s", (_label, body) => {
    expect(serverErrorMessage(new Error(`API 400: ${body}`), FALLBACK)).toBe(FALLBACK);
  });

  it("returns a sentence of exactly 300 characters", () => {
    const sentence = "a".repeat(300);
    const err = new Error(`API 400: {"error":"${sentence}"}`);
    expect(serverErrorMessage(err, FALLBACK)).toBe(sentence);
  });

  it("returns the fallback for a sentence of 301 characters", () => {
    const err = new Error(`API 400: {"error":"${"a".repeat(301)}"}`);
    expect(serverErrorMessage(err, FALLBACK)).toBe(FALLBACK);
  });

  it("measures the length after trimming", () => {
    const sentence = "a".repeat(300);
    const err = new Error(`API 400: {"error":"  ${sentence}  "}`);
    expect(serverErrorMessage(err, FALLBACK)).toBe(sentence);
  });
});

describe("a write while the API restarts, and one whose answer was lost", () => {
  const RESTARTING = new Error('API 503: {"error":"Klorn is restarting.","code":"RESTARTING"}');
  const OWN = "Klorn is updating. Nothing was sent or changed. Try again in a minute.";
  const CHECK_SENT =
    "This email may already have been sent. Check your Sent folder before trying again.";

  it("says in the screen's own words that nothing began", () => {
    expect(serverErrorMessage(RESTARTING, FALLBACK)).toBe(OWN);
    expect(writeFailure(RESTARTING, FALLBACK)).toBe(OWN);
    expect(sendFailure(RESTARTING, FALLBACK, false)).toBe(OWN);
  });

  it.each([
    ["no answer", new TypeError("Failed to fetch")],
    ["an empty 502", new Error("API 502: ")],
    ["a 502 with the server's words", new Error('API 502: {"error":"Bad gateway."}')],
    ["a 504", new Error("API 504: ")],
    ["a 520 page of a server in between", new Error("API 520: <html></html>")],
    ["a 503 without words", new Error("API 503: ")],
  ])("a send is never called unsent after %s", (_label, err) => {
    expect(sendFailure(err, FALLBACK, false)).toBe(CHECK_SENT);
  });

  it("without a connection from the start the mail cannot have left", () => {
    expect(sendFailure(new TypeError("Failed to fetch"), FALLBACK, true)).toBe(
      "Could not reach the server. Check your connection and try again.",
    );
  });

  it("a refusal in the API's own words stays as it is", () => {
    const refused = new Error('API 400: {"error":"Recipient is not valid."}');
    expect(sendFailure(refused, FALLBACK, false)).toBe("Recipient is not valid.");
    expect(writeFailure(refused, FALLBACK)).toBe(FALLBACK);
  });
});
