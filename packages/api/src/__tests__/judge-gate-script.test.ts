/**
 * scripts/judge-gate.sh decides the judge accuracy gate in CI (eval.yml) and
 * the weekly canary (judge-canary.yml). The judge (Claude Haiku 5.5) takes no
 * temperature, so since 2026-12-16 the script scores the set 3 times and
 * decides on the pooled runs (scripts/judge-gate-pool.ts), retrying a run once
 * on an outage (exit 3). These tests pin that decision table with a stub
 * `npx` that replays scripted poc-accuracy exit codes — no LLM. Two tests at
 * the end run the real pool script on scripted run results.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const API_DIR = resolve(__dirname, "../..");
const SCRIPT = join(API_DIR, "scripts/judge-gate.sh");
const TSX_CLI = createRequire(join(API_DIR, "package.json")).resolve("tsx/cli");

// poc-accuracy stand-in: replays the next scripted exit code; on 0 or 2 it
// writes the next scripted result (or an empty one) to --out, as poc-accuracy
// does. The pool call runs the real script when REAL_TSX is set, else exits
// FAKE_POOL_CODE. Bash builtins only: every fork costs seconds on a loaded
// Windows runner, and the first version (head/tail/mv/cat/cp) hit 60 s there.
const FAKE_NPX = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *judge-gate-pool.ts*)
    if [ -n "\${REAL_TSX:-}" ]; then shift; exec "$REAL_NODE" "$REAL_TSX" "$@"; fi
    exit "\${FAKE_POOL_CODE:-0}"
    ;;
esac
read -r call < "$FAKE_RESULTS/call" 2>/dev/null || call=0
call=$((call + 1))
echo "$call" > "$FAKE_RESULTS/call"
mapfile -t codes < "$FAKE_CODES"
code="\${codes[call - 1]:-0}"
if [ "$code" = "0" ] || [ "$code" = "2" ]; then
  for arg; do
    case "$arg" in --out=*) out="\${arg#--out=}" ;; esac
  done
  read -r n < "$FAKE_RESULTS/next" 2>/dev/null || n=1
  body='{"rows":[]}'
  if [ -f "$FAKE_RESULTS/$n.json" ]; then IFS= read -r -d '' body < "$FAKE_RESULTS/$n.json"; fi
  printf '%s\\n' "$body" > "$out"
  echo $((n + 1)) > "$FAKE_RESULTS/next"
fi
exit "$code"
`;

// Each case runs the real gate script: bash plus 4-5 stub calls (and a tsx
// start for the real-pool cases). That is under a second on Linux CI but took
// 30-80 s per case on a Windows machine running the full suite (2026-12-16).
const GATE_TIMEOUT_MS = 180_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Row = { id: string; truth: string; predicted: string };

interface GateOptions {
  evalSet?: string;
  poolCode?: number;
  /** Scored results, one per counted run; given, the real pool script runs. */
  results?: Row[][];
}

function runGate(codes: number[], options: GateOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "judge-gate-"));
  dirs.push(dir);
  const npx = join(dir, "npx");
  writeFileSync(npx, FAKE_NPX);
  chmodSync(npx, 0o755);
  const codesFile = join(dir, "codes");
  writeFileSync(codesFile, `${codes.join("\n")}\n`);
  const log = join(dir, "calls");
  writeFileSync(log, "");
  (options.results ?? []).forEach((rows, i) => {
    writeFileSync(join(dir, `${i + 1}.json`), JSON.stringify({ rows }));
  });

  const result = spawnSync("bash", [SCRIPT, options.evalSet ?? "eval/judge-eval-set.json"], {
    cwd: API_DIR,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
      FAKE_CODES: codesFile,
      FAKE_LOG: log,
      FAKE_RESULTS: dir,
      FAKE_POOL_CODE: String(options.poolCode ?? 0),
      REAL_NODE: process.execPath,
      REAL_TSX: options.results ? TSX_CLI : "",
      JUDGE_GATE_RETRY_PAUSE_SECONDS: "0",
      JUDGE_GATE_RUNS: "3",
    },
  });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  return {
    exit: result.status,
    scored: calls.filter((c) => c.includes("poc-accuracy.ts")),
    pooled: calls.filter((c) => c.includes("judge-gate-pool.ts")),
    out: `${result.stdout}${result.stderr}`,
  };
}

describe("judge-gate.sh decision table", () => {
  it.each([
    { codes: [0, 0, 0], pool: 0, exit: 0, scored: 3, why: "three runs, the pool passes" },
    { codes: [0, 0, 0], pool: 2, exit: 2, scored: 3, why: "the pool missing a floor fails" },
    { codes: [2, 0, 0], pool: 0, exit: 0, scored: 3, why: "one run failing alone does not decide" },
    { codes: [2, 2, 2], pool: 2, exit: 2, scored: 3, why: "every run is scored, the pool decides" },
    { codes: [3, 0, 0, 0], pool: 0, exit: 0, scored: 4, why: "an outage is retried once" },
    { codes: [0, 3, 2, 0], pool: 0, exit: 0, scored: 4, why: "a retried run still counts" },
    { codes: [0, 3, 3], pool: 0, exit: 3, scored: 3, why: "a second outage stops, no verdict" },
    { codes: [1], pool: 0, exit: 1, scored: 1, why: "a crash stops the gate (fails closed)" },
    { codes: [0, 0, 1], pool: 0, exit: 1, scored: 3, why: "a crash on the last run fails closed" },
  ])(
    "$codes, pool $pool → exit $exit after $scored scored run(s): $why",
    ({ codes, pool, exit, scored }) => {
      const result = runGate(codes, { poolCode: pool });
      expect(result.exit).toBe(exit);
      expect(result.scored).toHaveLength(scored);
      // The pool decides only when every run produced a measurement.
      expect(result.pooled).toHaveLength(exit === 0 || exit === 2 ? 1 : 0);
    },
    GATE_TIMEOUT_MS,
  );

  it("scores the eval set it was given and pools the three results", () => {
    const { scored, pooled } = runGate([0, 0, 0], { evalSet: "eval/real-eval-set.json" });
    expect(scored).toHaveLength(3);
    scored.forEach((call, i) => {
      expect(call).toMatch(
        new RegExp(
          `^tsx scripts/poc-accuracy\\.ts --in=eval/real-eval-set\\.json --concurrency=2 --delay=500 --out=\\S+run-${i + 1}\\.json$`,
        ),
      );
    });
    expect(pooled[0]).toMatch(
      /^tsx scripts\/judge-gate-pool\.ts \S+run-1\.json \S+run-2\.json \S+run-3\.json$/,
    );
  });

  it(
    "says in the log when the pool passed although a run failed alone",
    () => {
      const { out } = runGate([2, 0, 0]);
      expect(out).toMatch(/::warning::1 of 3 runs missed a floor on their own/);
    },
    GATE_TIMEOUT_MS,
  );

  it("refuses to run without an eval set", () => {
    const result = spawnSync("bash", [SCRIPT], { encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/usage/);
  });
});

describe("judge-gate.sh with the real pool script", () => {
  // 14 PUSH + 46 others, like the committed set; `misses` are predicted QUEUE.
  function rows(misses: string[]): Row[] {
    const out: Row[] = [];
    for (let i = 0; i < 14; i++) {
      const id = `push-${i}`;
      out.push({ id, truth: "PUSH", predicted: misses.includes(id) ? "QUEUE" : "PUSH" });
    }
    for (let i = 0; i < 46; i++) out.push({ id: `queue-${i}`, truth: "QUEUE", predicted: "QUEUE" });
    return out;
  }

  it(
    "passes when a flipping item fails one run alone",
    () => {
      const result = runGate([2, 0, 0], {
        results: [rows(["push-0", "push-1"]), rows(["push-0"]), rows([])],
      });
      expect(result.out).toMatch(/\[PASS\] PUSH recall: 92\.9% \(floor 90%\) — 39\/42/);
      expect(result.out).toMatch(/push-0 truth PUSH: wrong 2\/3/);
      expect(result.exit).toBe(0);
    },
    GATE_TIMEOUT_MS,
  );

  it(
    "fails when two urgent mails are missed in every run",
    () => {
      const always = rows(["push-0", "push-1"]);
      const result = runGate([2, 2, 2], { results: [always, always, always] });
      expect(result.out).toMatch(/\[FAIL\] PUSH recall: 85\.7% \(floor 90%\) — 36\/42/);
      expect(result.exit).toBe(2);
    },
    GATE_TIMEOUT_MS,
  );
});
