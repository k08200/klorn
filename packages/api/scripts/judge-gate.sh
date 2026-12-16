#!/usr/bin/env bash
# Judge accuracy gate for a judge that runs without temperature (Claude 5.5).
# Used by .github/workflows/eval.yml (PR gate) and judge-canary.yml (weekly).
#
# Usage (from packages/api): bash scripts/judge-gate.sh <eval-set.json>
#
# The gate scores the set JUDGE_GATE_RUNS times (3) and decides on the pooled
# runs (scripts/judge-gate-pool.ts): the committed floors are applied to the
# mean of the runs. The Claude 5.5 family takes no temperature, so one item
# can flip between runs of the same code; until 2026-12-16 the gate decided on
# one run plus one re-run on a floor failure, and a single flipping item
# (eval-039) decided it at random. Pooled, an item the judge misses in every
# run still costs what it did, while a coin-flip item costs its flip rate.
# eval/README.md ("Labels reconciled", entry 4) records the decision.
#
# poc-accuracy.ts exits 0 (pass), 2 (that run missed a floor), or 3
# (instrument degraded: at least one item fell to the keyword fallback —
# provider error, credit, rate limit — so the numbers measure the fallback,
# not the judge). Per run:
#  - 0 or 2: the run counts; its own verdict is only printed.
#  - 3: retried once after a pause (three false fails on 2026-07-16). A second
#    3 stops the gate with exit 3 — a degraded run is not a measurement.
#  - Anything else (a crash) stops the gate with that code: it fails closed.
#
# The exit code is the pool's: 0 pass, 2 a floor failed, 1 unreadable result.
set -u

eval_set="${1:?usage: bash scripts/judge-gate.sh <eval-set.json>}"
# Overridable only so the decision-table test does not sleep.
readonly RETRY_PAUSE_SECONDS="${JUDGE_GATE_RETRY_PAUSE_SECONDS:-60}"
readonly RUNS="${JUDGE_GATE_RUNS:-3}"

out_dir="$(mktemp -d)"
trap 'rm -rf "$out_dir"' EXIT

score() {
  npx tsx scripts/poc-accuracy.ts --in="$eval_set" --concurrency=2 --delay=500 --out="$1"
}

score_with_outage_retry() {
  score "$1"
  local code=$?
  if [ "$code" = "3" ]; then
    echo "::warning::Instrument degraded (provider unreachable) — retrying once in ${RETRY_PAUSE_SECONDS}s"
    sleep "$RETRY_PAUSE_SECONDS"
    score "$1"
    code=$?
  fi
  return "$code"
}

results=()
failed_alone=0
for ((run = 1; run <= RUNS; run++)); do
  echo "=== Judge gate: run ${run} of ${RUNS} ==="
  out="${out_dir}/run-${run}.json"
  score_with_outage_retry "$out"
  code=$?
  case "$code" in
    0) ;;
    2) failed_alone=$((failed_alone + 1)) ;;
    *)
      echo "::error::Run ${run} of ${RUNS} exited ${code} — the gate stops without a verdict."
      exit "$code"
      ;;
  esac
  results+=("$out")
done

npx tsx scripts/judge-gate-pool.ts "${results[@]}"
code=$?
if [ "$code" = "0" ] && [ "$failed_alone" -gt 0 ]; then
  echo "::warning::${failed_alone} of ${RUNS} runs missed a floor on their own; the pooled runs pass. The per-item misses are above — an item that is wrong in most runs is a regression even while this gate is green."
fi
exit "$code"
