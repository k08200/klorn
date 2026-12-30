/**
 * The Update line of the installed Windows app
 * (packages/web/src/lib/native/windows-update.ts): only our own feed counts, and
 * only the installer on our own release of that version can be opened.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  installerUrl,
  isNewer,
  laterMark,
  parseFeed,
  updateOffer,
} from "../../../web/src/lib/native/windows-update";

const DOWNLOAD = "https://github.com/k08200/klorn/releases/download";
const feed = (version: string, url = installerUrl(version)) => ({
  version,
  platforms: { "windows-x86_64": { url } },
});

describe("the installer's address", () => {
  it("carries the version in its name from 0.4.1 on", () => {
    expect(installerUrl("0.4.0")).toBe(`${DOWNLOAD}/desktop-win-v0.4.0/Klorn-windows-setup.exe`);
    expect(installerUrl("0.4.1")).toBe(
      `${DOWNLOAD}/desktop-win-v0.4.1/Klorn-windows-setup-0.4.1.exe`,
    );
    expect(installerUrl("0.10.0")).toContain("Klorn-windows-setup-0.10.0.exe");
  });
});

describe("the feed", () => {
  it("names a version and its own installer", () => {
    expect(parseFeed(feed("0.4.1"))).toEqual({ version: "0.4.1", url: installerUrl("0.4.1") });
  });

  it("anything else is no feed", () => {
    for (const raw of [
      null,
      "<!DOCTYPE html>",
      [],
      {},
      { version: "0.4.1" },
      { version: "0.4.1", platforms: {} },
      feed("latest"),
      feed("0.4"),
      feed("0.4.1", "https://example.com/Klorn-windows-setup-0.4.1.exe"),
      feed("0.4.1", installerUrl("0.4.0")),
      feed("0.4.1", `${installerUrl("0.4.1")}?x=1`),
    ]) {
      expect(parseFeed(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("the file this web app serves, when there is one, is a feed", () => {
    const file = new URL("../../../web/public/desktop-win/latest.json", import.meta.url);
    if (!existsSync(file)) return;
    expect(parseFeed(JSON.parse(readFileSync(file, "utf8")))).not.toBeNull();
  });
});

describe("the offer", () => {
  const now = new Date(2026, 11, 25, 9);
  const offer = (installed: unknown, later: string | null = null) =>
    updateOffer({ installed, feed: parseFeed(feed("0.4.1")), later, now })?.version ?? null;

  it("goes to an older app only", () => {
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(offer("0.3.0")).toBe("0.4.1");
    expect(offer("0.4.0")).toBe("0.4.1");
    expect(offer("0.4.1")).toBeNull();
    expect(offer("0.5.0")).toBeNull();
    // Unknown is not old: nothing is offered on a guess.
    for (const unknown of [null, undefined, "", "dev", 4]) expect(offer(unknown)).toBeNull();
    expect(updateOffer({ installed: "0.3.0", feed: null, later: null, now })).toBeNull();
  });

  it("Later holds for that version until the next day", () => {
    expect(offer("0.4.0", laterMark("0.4.1", now))).toBeNull();
    expect(offer("0.4.0", laterMark("0.4.1", new Date(2026, 11, 24, 23)))).toBe("0.4.1");
    expect(offer("0.4.0", laterMark("0.4.0", now))).toBe("0.4.1");
  });
});
