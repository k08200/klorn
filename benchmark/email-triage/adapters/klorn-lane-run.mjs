#!/usr/bin/env node
// Example adapter: a Klorn lane-benchmark run file (scripts/lane-bench.ts output,
// rows of {id, predicted, facts?}) → a predictions file for score.mjs.
//
//   node benchmark/email-triage/adapters/klorn-lane-run.mjs --in=v3.1.json --out=pred.jsonl [--as=lanes|levels|facts]
//
// The run file carries the lane benchmark's own ids; data/id-map.json turns them
// into the ids used here.
//
// lanes  → {"id","folder"} with Klorn's five lanes        (score with mappings/klorn-5-lanes.json)
// levels → {"id","folder"} with MEETING folded into TODO  (score with mappings/four-levels.json)
// facts  → the three answers read from the v3 facts, where the run carries them
import { readFileSync, writeFileSync } from "node:fs";
import { arg } from "../lib.mjs";

const LEVEL = { PUSH: "NOW", MEETING: "TODO", QUEUE: "TODO", INFO: "KEEP", SILENT: "HIDE" };
const DAY = 86_400_000;

/** v3 facts → the three answers. `receivedAt` anchors "within 24 hours". */
export function answersFromFacts(facts, receivedAt) {
  const now = Date.parse(receivedAt);
  const phishing = facts.risk.includes("phishing_suspect");
  const dueSoon = facts.asks.some((a) => {
    const at = a.due ? Date.parse(a.due) : Number.NaN;
    return Number.isFinite(at) && at >= now - DAY && at <= now + DAY;
  });
  const risk = facts.risk.includes("payment_failed") || facts.risk.includes("security_alert");
  const wants = facts.asks.length > 0 || facts.transaction?.actionRequired === true;
  const act = phishing ? "never" : dueSoon || (risk && wants) ? "within_24h" : wants || facts.threadTurn === "mine_to_reply" ? "later" : "never";
  const kind = phishing
    ? "phishing"
    : facts.event || facts.kind === "meeting"
      ? "scheduling"
      : facts.kind === "personal" || facts.kind === "work_thread"
        ? "personal"
        : facts.kind === "newsletter"
          ? "reading"
          : facts.kind === "promotion"
            ? "promotion"
            : "record";
  const reply = !phishing && facts.kind !== "promotion" && facts.asks.some((a) => a.kind !== "pay") ? "yes" : "no";
  return { act, kind, reply };
}

if (process.argv[1]?.endsWith("klorn-lane-run.mjs")) {
  const [input, out, as] = [arg("in"), arg("out"), arg("as") ?? "lanes"];
  if (!input || !out) {
    console.error("usage: klorn-lane-run.mjs --in=<run.json> --out=<pred.jsonl> [--as=lanes|levels|facts]");
    process.exit(1);
  }
  const run = JSON.parse(readFileSync(input, "utf8"));
  const received = new Map(
    readFileSync(arg("mails") ?? "benchmark/email-triage/data/boundary.mails.jsonl", "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .map((m) => [m.id, m.receivedAt]),
  );
  const newId = new Map(
    Object.entries(JSON.parse(readFileSync("benchmark/email-triage/data/id-map.json", "utf8"))).map(([id, old]) => [old, id]),
  );
  const rows = run.rows
    .filter((r) => newId.has(r.id))
    .map((r) => ({ ...r, id: newId.get(r.id) }))
    .map((r) =>
      as === "facts"
        ? r.facts
          ? { id: r.id, ...answersFromFacts(r.facts, received.get(r.id)) }
          : null
        : { id: r.id, folder: as === "levels" ? LEVEL[r.predicted] : r.predicted },
    )
    .filter(Boolean);
  writeFileSync(out, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  console.log(`${rows.length} predictions → ${out}`);
}
