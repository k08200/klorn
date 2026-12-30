#!/usr/bin/env node
/**
 * The website must hand out the newest Windows installer.
 *
 * A Windows release is never GitHub's "Latest" (that slot belongs to the Mac
 * app, see desktop-win-release.yml), so the pages link one tag by name and a
 * release does not move them. On 2026-12-25 0.4.0 was published while the site
 * still gave out 0.3.0, and every check was green.
 *
 * Fails when:
 *   1. a page in PAGES has no Windows installer link
 *   2. any page under website/ names a desktop-win-v* tag other than the
 *      newest published one
 *   3. that release has no installer, or a page names another file, in a link
 *      or in the install steps. The name comes from the release:
 *      Klorn-windows-setup.exe up to 0.4.0, Klorn-windows-setup-<version>.exe
 *      from 0.4.1 on
 *   4. the releases cannot be read (unknown is not a pass)
 *   5. the installed app's update feed (packages/web/public/desktop-win/
 *      latest.json; no file = no offer) names a release or an installer that
 *      is not published. It may stay behind the newest one: offering a release
 *      is a step of its own.
 *
 * Usage: node check-windows-download.mjs [websiteDir]
 * GITHUB_REPOSITORY picks the repository; GITHUB_TOKEN raises the rate limit.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

export const PAGES = ["", "ko/", "zh/"].flatMap((lang) => [
  `${lang}index.html`,
  `${lang}download/index.html`,
]);
const TAG = /^desktop-win-v(\d+)\.(\d+)\.(\d+)$/;
const NAMED_TAG = /desktop-win-v\d+(?:\.\d+)*/g;
const INSTALLER = /^Klorn-windows-setup(?:-(\d+\.\d+\.\d+))?\.exe$/;
const NAMED_INSTALLER = /Klorn-windows-setup[\w.-]*\.exe/g;
const PER_PAGE = 100;
const FEED = "packages/web/public/desktop-win/latest.json";

function compareTags(a, b) {
  const [, ...x] = TAG.exec(a).map(Number);
  const [, ...y] = TAG.exec(b).map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The highest published Windows version: no drafts, no pre-releases. */
export function newestWindowsRelease(releases) {
  return releases
    .filter((r) => !r.draft && !r.prerelease && TAG.test(r.tag_name))
    .sort((a, b) => compareTags(b.tag_name, a.tag_name))[0];
}

/** Problems found; empty = pass. `files` maps a path under website/ to its text. */
export function checkWindowsDownload(files, releases) {
  const newest = newestWindowsRelease(releases);
  if (!newest) return ["no published desktop-win-v* release found"];
  const tag = newest.tag_name;
  const version = tag.slice("desktop-win-v".length);
  const installer = newest.assets.find((asset) => {
    const match = INSTALLER.exec(asset.name);
    return match && (match[1] === undefined || match[1] === version);
  })?.name;
  if (!installer) return [`release ${tag} has no Klorn-windows-setup installer`];

  const problems = [];
  for (const page of PAGES) {
    const text = files[page] ?? "";
    if (!text.includes(`/releases/download/${tag}/${installer}"`)) {
      problems.push(`${page}: no link to ${tag}/${installer}`);
    }
    if (page.endsWith("download/index.html") && !text.includes(`<code>${installer}</code>`)) {
      problems.push(`${page}: the install steps do not name ${installer}`);
    }
  }
  for (const [path, text] of Object.entries(files)) {
    for (const named of new Set(text.match(NAMED_TAG) ?? [])) {
      if (named !== tag) problems.push(`${path}: names ${named}, the newest release is ${tag}`);
    }
    for (const named of new Set(text.match(NAMED_INSTALLER) ?? [])) {
      if (named !== installer) problems.push(`${path}: names ${named}, the file is ${installer}`);
    }
  }
  return problems;
}

/** Problems with the update feed; `text` null = no file, no offer. */
export function checkWindowsFeed(text, releases) {
  if (text === null) return [];
  let feed;
  try {
    feed = JSON.parse(text);
  } catch {
    return ["update feed: not JSON"];
  }
  const tag = `desktop-win-v${feed?.version}`;
  const url = feed?.platforms?.["windows-x86_64"]?.url;
  const release = releases.find((r) => r.tag_name === tag && !r.draft && !r.prerelease);
  if (!TAG.test(tag) || !release) return [`update feed: ${tag} is not a published release`];
  const offered = release.assets.some(
    (asset) => INSTALLER.test(asset.name) && url?.endsWith(`/download/${tag}/${asset.name}`),
  );
  return offered ? [] : [`update feed: ${url} is not an installer of ${tag}`];
}

function readSite(dir) {
  const files = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(html|js|txt)$/.test(entry.name)) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    files[relative(dir, path).replaceAll("\\", "/")] = readFileSync(path, "utf8");
  }
  return files;
}

async function readReleases(repository, token) {
  const releases = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${repository}/releases?per_page=${PER_PAGE}&page=${page}`;
    const response = await fetch(url, {
      headers: {
        accept: "application/vnd.github+json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response.ok) throw new Error(`GitHub releases: HTTP ${response.status}`);
    const batch = await response.json();
    releases.push(...batch);
    if (batch.length < PER_PAGE) return releases;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const releases = await readReleases(
    process.env.GITHUB_REPOSITORY || "k08200/klorn",
    process.env.GITHUB_TOKEN,
  );
  const problems = [
    ...checkWindowsDownload(readSite(process.argv[2] ?? "website"), releases),
    ...checkWindowsFeed(existsSync(FEED) ? readFileSync(FEED, "utf8") : null, releases),
  ];
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exit(1);
  }
  console.log(`Windows download: every page names ${newestWindowsRelease(releases).tag_name}`);
}
