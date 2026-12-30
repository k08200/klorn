import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import * as script from "../../../../.github/scripts/check-windows-download.mjs";

const { checkWindowsDownload, checkWindowsFeed, newestWindowsRelease, PAGES } = script as {
  checkWindowsFeed: (text: string | null, releases: unknown[]) => string[];
  checkWindowsDownload: (files: Record<string, string>, releases: unknown[]) => string[];
  newestWindowsRelease: (releases: unknown[]) => { tag_name: string } | undefined;
  PAGES: string[];
};

const PLAIN = "Klorn-windows-setup.exe";
const V040 = "desktop-win-v0.4.0";
const V041 = "desktop-win-v0.4.1";
const NAME_041 = "Klorn-windows-setup-0.4.1.exe";

const release = (tag_name: string, file = PLAIN, over: object = {}) => ({
  tag_name,
  draft: false,
  prerelease: false,
  assets: [{ name: file }],
  ...over,
});
const page = (tag: string, linked = PLAIN, step = linked) =>
  `<a href="https://github.com/k08200/klorn/releases/download/${tag}/${linked}">Windows</a>` +
  `<li>Run <code>${step}</code>.</li>`;
const site = (html: string): Record<string, string> =>
  Object.fromEntries(PAGES.map((path) => [path, html]));

describe("check-windows-download", () => {
  it("passes on the plain name of 0.4.0 and the versioned name of 0.4.1", () => {
    expect(
      checkWindowsDownload(site(page(V040)), [release("desktop-win-v0.3.0"), release(V040)]),
    ).toEqual([]);
    expect(
      checkWindowsDownload(site(page(V041, NAME_041)), [release(V041, NAME_041), release(V040)]),
    ).toEqual([]);
  });

  it("names every page a release left behind", () => {
    const problems = checkWindowsDownload(site(page(V040)), [release(V041, NAME_041)]);
    for (const path of PAGES) {
      expect(problems.some((problem) => problem.startsWith(`${path}: names ${V040}`))).toBe(true);
    }
  });

  it("fails when only the link was moved and the steps keep the old file name", () => {
    const problems = checkWindowsDownload(site(page(V041, NAME_041, PLAIN)), [
      release(V041, NAME_041),
    ]);
    expect(problems).toContain(`download/index.html: the install steps do not name ${NAME_041}`);
  });

  it("fails when only the tag was moved and the link keeps the old file name", () => {
    const problems = checkWindowsDownload(site(page(V041, PLAIN, NAME_041)), [
      release(V041, NAME_041),
    ]);
    expect(problems).toContain(`index.html: no link to ${V041}/${NAME_041}`);
  });

  it("orders versions as numbers and skips drafts, pre-releases and Mac tags", () => {
    const releases = [
      release("desktop-win-v0.9.0"),
      release("desktop-win-v0.10.0"),
      release("desktop-win-v0.11.0", PLAIN, { draft: true }),
      release("desktop-win-v0.12.0", PLAIN, { prerelease: true }),
      release("desktop-v0.4.80129"),
    ];
    expect(newestWindowsRelease(releases)?.tag_name).toBe("desktop-win-v0.10.0");
  });

  it("fails on a page without the link and on an old tag elsewhere on the site", () => {
    const files = { ...site(page(V040)), "ko/index.html": "", "blog/post/index.html": V041 };
    expect(checkWindowsDownload(files, [release(V040)])).toHaveLength(2);
  });

  it("fails without a release, without an installer, or with another version's installer", () => {
    const files = site(page(V040));
    expect(checkWindowsDownload(files, [])).toHaveLength(1);
    expect(checkWindowsDownload(files, [release(V040, PLAIN, { assets: [] })])).toHaveLength(1);
    expect(checkWindowsDownload(files, [release(V040, NAME_041)])).toHaveLength(1);
  });
});

describe("the installed app's update feed", () => {
  const releases = [release(V040), release(V041, NAME_041)];
  const feed = (version: string, tag: string, file: string) =>
    JSON.stringify({
      version,
      platforms: {
        "windows-x86_64": {
          url: `https://github.com/k08200/klorn/releases/download/${tag}/${file}`,
        },
      },
    });

  it("passes without a file, and with a published release, the newest or not", () => {
    expect(checkWindowsFeed(null, releases)).toEqual([]);
    expect(checkWindowsFeed(feed("0.4.1", V041, NAME_041), releases)).toEqual([]);
    expect(checkWindowsFeed(feed("0.4.0", V040, PLAIN), releases)).toEqual([]);
  });

  it("fails on a release that is not there, another file, a draft, or no JSON", () => {
    for (const [text, known] of [
      [feed("0.4.2", "desktop-win-v0.4.2", "Klorn-windows-setup-0.4.2.exe"), releases],
      [feed("0.4.1", V041, PLAIN), releases],
      [feed("0.4.1", V040, PLAIN), releases],
      [feed("0.4.1", V041, NAME_041), [release(V041, NAME_041, { draft: true })]],
      ["<!DOCTYPE html>", releases],
      ["null", releases],
    ] as const) {
      expect(checkWindowsFeed(text, [...known]), text).toHaveLength(1);
    }
  });
});
