import assert from "node:assert/strict";
import { test } from "node:test";
import { checked } from "./same-tree.mjs";

const MAIN = "m".repeat(40);
const HEAD = "h".repeat(40);

/** A GitHub with one merged pull request. */
function github({ headTree = "t1", pulls, runs } = {}) {
  return (path) => {
    if (path === `commits/${MAIN}/pulls`)
      return pulls ?? [{ merged_at: "2027-01-01", merge_commit_sha: MAIN, head: { sha: HEAD } }];
    if (path === `commits/${MAIN}`) return { commit: { tree: { sha: "t1" } } };
    if (path === `commits/${HEAD}`) return { commit: { tree: { sha: headTree } } };
    if (path.startsWith(`actions/runs?head_sha=${HEAD}&event=pull_request`))
      return { workflow_runs: runs ?? [{ name: "CI", run_number: 7, status: "completed", conclusion: "success" }] };
    throw new Error(`not expected: ${path}`);
  };
}
const ci = (run) => github({ runs: [{ name: "CI", run_number: 7, status: "completed", conclusion: "success", ...run }] });

test("the same files and a green pull request need no second run", () => {
  assert.equal(checked(MAIN, "CI", github()).same, true);
});

test("everything else runs on main", () => {
  for (const [why, ask] of Object.entries({
    "other files: the base had moved": github({ headTree: "t2" }),
    "a push without a pull request": github({ pulls: [] }),
    "a pull request that only contains the commit": github({
      pulls: [{ merged_at: "2027-01-01", merge_commit_sha: "x", head: { sha: HEAD } }],
    }),
    "a pull request that was not merged": github({
      pulls: [{ merged_at: null, merge_commit_sha: MAIN, head: { sha: HEAD } }],
    }),
    red: ci({ conclusion: "failure" }),
    "called off": ci({ conclusion: "cancelled" }),
    "still running": ci({ status: "in_progress", conclusion: null }),
    "never started": github({ runs: [] }),
  }))
    assert.equal(checked(MAIN, "CI", ask).same, false, why);
});

test("the newest run counts", () => {
  const green = { name: "CI", run_number: 7, status: "completed", conclusion: "success" };
  const red = { ...green, run_number: 8, conclusion: "failure" };
  assert.equal(checked(MAIN, "CI", github({ runs: [red, green] })).same, false);
});

test("a workflow the change does not touch has no run, and needs none", () => {
  assert.equal(checked(MAIN, "Web E2E", github()).same, true);
});
