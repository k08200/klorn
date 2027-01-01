#!/usr/bin/env node
/**
 * Was exactly this content already checked in its pull request?
 *
 * A merge makes a new commit, but when the pull request was up to date its files are
 * the same to the last byte: git gives both the same tree. Then the answers of the
 * pull request are the answers for the merge, and nothing is checked twice. In every
 * other case (a push without a pull request, a base that moved, a check that is not
 * finished or not green) the answer is "no", and everything runs on main.
 *
 *   node .github/scripts/same-tree.mjs <commit on main> <workflow name>
 *
 * Needs GH_TOKEN and GITHUB_REPOSITORY. Prints why, and last "same=yes" or "same=no".
 * "no" too when GitHub cannot be asked: rather once too often than not at all.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function api(path, ...rest) {
  const out = execFileSync("gh", ["api", `repos/${process.env.GITHUB_REPOSITORY}/${path}`, ...rest], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out.trim() ? JSON.parse(out) : null;
}

/** All pages of a list that stands under `key`. */
export function list(path, key, ask = api) {
  const all = [];
  for (let page = 1; ; page++) {
    const part = ask(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`)[key];
    all.push(...part);
    if (part.length < 100) return all;
  }
}

/** The head of the pull request that became `sha`, when its tree is the same. Else null. */
export function sameHead(sha, ask = api) {
  const pulls = ask(`commits/${sha}/pulls`).filter((p) => p.merged_at && p.merge_commit_sha === sha);
  if (pulls.length !== 1) return null;
  const head = pulls[0].head.sha;
  const tree = (c) => ask(`commits/${c}`).commit.tree.sha;
  return tree(sha) === tree(head) ? head : null;
}

/** The newest run of each workflow for this head, as a pull request started it. */
export function pullRuns(head, ask = api) {
  const newest = new Map();
  for (const run of list(`actions/runs?head_sha=${head}&event=pull_request`, "workflow_runs", ask)) {
    const known = newest.get(run.name);
    if (!known || run.run_number > known.run_number) newest.set(run.name, run);
  }
  return [...newest.values()];
}

/** Why this workflow need not run again for `sha`, or why it must. */
export function checked(sha, workflow, ask = api) {
  const head = sameHead(sha, ask);
  if (!head) return { same: false, why: "no pull request with exactly these files" };
  const run = pullRuns(head, ask).find((r) => r.name === workflow);
  // A workflow with a path filter did not start: the change does not touch it.
  if (!run && workflow !== "CI") return { same: true, why: `${head} did not need ${workflow}` };
  if (run?.status !== "completed" || run.conclusion !== "success")
    return { same: false, why: `${workflow} of ${head}: ${run?.conclusion ?? run?.status ?? "missing"}` };
  return { same: true, why: `${workflow} was green for ${head}, which has the same files` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let answer;
  try {
    answer = checked(process.argv[2], process.argv[3]);
  } catch (err) {
    answer = { same: false, why: `GitHub could not be asked: ${String(err.stderr || err.message).trim()}` };
  }
  console.log(answer.why);
  console.log(`same=${answer.same ? "yes" : "no"}`);
}
