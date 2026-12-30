/**
 * The mark of this web build: compiled into the page (NEXT_PUBLIC_WEB_BUILD),
 * served as public/build-mark.json for open pages to compare with, and as
 * public/build-mark.js, which public/sw.js imports. A browser
 * offers a new worker only when sw.js or a script it imports has changed, so
 * without the mark an open window never learns of a deploy.
 *
 * It names what the web is built from, not the commit: a deploy that changes
 * nothing here asks nobody to refresh.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const WEB_DIR = path.join(import.meta.dirname, "..");
const SOURCES = ["HEAD:./", "HEAD:../contract", "HEAD:../../pnpm-lock.yaml"];

function webSources() {
  try {
    const options = { cwd: WEB_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };
    const trees = execFileSync("git", ["rev-parse", ...SOURCES], options);
    return createHash("sha256").update(trees).digest("hex").slice(0, 16);
  } catch {
    // No git here (an image build): the host's commit, else no mark at all.
    return (process.env.CF_PAGES_COMMIT_SHA ?? "").replace(/[^0-9a-f]/g, "").slice(0, 16);
  }
}

function writeIfChanged(name, text) {
  const file = path.join(WEB_DIR, "public", name);
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  writeFileSync(file, text);
}

export function writeBuildMark() {
  const build = webSources();
  writeIfChanged("build-mark.js", `self.KLORN_BUILD = ${JSON.stringify(build)};\n`);
  writeIfChanged("build-mark.json", `${JSON.stringify({ build })}\n`);
  return build;
}
