/**
 * The server mark inside an API key or MCP OAuth token (mcp/credential-mark.ts):
 * this server can tell its own from a made-up one without a database read. It
 * never authenticates; the rate limit of POST /api/mcp is its only reader.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasServerMark, mintCredential } from "../mcp/credential-mark.js";
import { fastestCpuMs, MB, repeatTo } from "./helpers/linear-timing.js";

const PREFIX = "klorn_sk_";
const SECRET_CHARS = 64;

const flip = (text: string, index: number) =>
  `${text.slice(0, index)}${text[index] === "0" ? "1" : "0"}${text.slice(index + 1)}`;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("mintCredential", () => {
  it("keeps the shape every reader of the format expects, and is never the same twice", () => {
    const minted = Array.from({ length: 100 }, () => mintCredential(PREFIX));
    for (const credential of minted) expect(credential).toMatch(/^klorn_sk_[0-9a-f]{64}$/);
    // The random part alone is already unique.
    expect(new Set(minted.map((c) => c.slice(0, PREFIX.length + 40))).size).toBe(minted.length);
  });

  it("marks what it mints", () => {
    expect(hasServerMark(mintCredential(PREFIX))).toBe(true);
  });
});

describe("hasServerMark", () => {
  it("is false once any character of the secret changes", () => {
    const credential = mintCredential(PREFIX);
    for (let i = 0; i < SECRET_CHARS; i++) {
      expect(hasServerMark(flip(credential, PREFIX.length + i))).toBe(false);
    }
  });

  it("is false under another prefix, so one kind cannot pass for another", () => {
    const secret = mintCredential("klorn_ort_").slice("klorn_ort_".length);
    expect(hasServerMark(`klorn_oat_${secret}`)).toBe(false);
  });

  it("is false for a made-up secret and for one minted before marks", () => {
    for (let i = 0; i < 100; i++) {
      expect(hasServerMark(`${PREFIX}${randomBytes(32).toString("hex")}`)).toBe(false);
    }
  });

  it.each([
    ["", "an empty string"],
    [PREFIX, "only a prefix"],
    ["eyJhbGciOi.jwt.token", "a session token"],
    [mintCredential(PREFIX).toUpperCase(), "upper case"],
    [mintCredential(PREFIX).slice(0, -1), "one character short"],
    [`${mintCredential(PREFIX)}0`, "one character long"],
    [`${mintCredential(PREFIX).slice(0, -1)}é`, "a character of two bytes"],
    [`${mintCredential(PREFIX)}\n`, "a trailing newline"],
    [`a${mintCredential(PREFIX)}`, "a letter before the prefix"],
    [`${PREFIX}abc${mintCredential(PREFIX).slice(PREFIX.length)}`, "hex before the secret"],
    [mintCredential(PREFIX).replace(PREFIX, "klorn_xx_"), "a prefix this server never mints"],
  ])("is false, and does not throw, for %j (%s)", (value) => {
    expect(hasServerMark(value)).toBe(false);
  });

  it("is false for what a server with another JWT_SECRET minted", async () => {
    vi.resetModules();
    vi.stubEnv("JWT_SECRET", randomUUID());
    const other = await import("../mcp/credential-mark.js");
    const credential = other.mintCredential(PREFIX);
    expect(other.hasServerMark(credential)).toBe(true);
    expect(hasServerMark(credential)).toBe(false);
  });

  // It runs on the raw header before any limit counts the request.
  it.each([
    ["only letters a hex digit can be", ""],
    ["the same after a real prefix", PREFIX],
  ])("costs next to nothing on a long value: %s", (_what, prefix) => {
    const value = repeatTo(MB, "a", prefix, "!");
    expect(fastestCpuMs(() => hasServerMark(value))).toBeLessThan(20);
  });
});
