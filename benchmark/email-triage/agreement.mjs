#!/usr/bin/env node
// Agreement between two labelers (and each against the candidate labels).
//
//   node benchmark/email-triage/agreement.mjs --a=<path>/sheet-A.csv --b=<path>/sheet-B.csv
//        [--labels=benchmark/email-triage/data/boundary.candidate-labels.jsonl]
//
// Run from the repository root. Reads the files the labelling page saves (columns id, act, kind, reply, …)
// or a predictions JSONL. Prints Cohen's kappa per question; a question is an
// answer key only at kappa >= 0.80 between two humans (standard §8) on at least
// 150 mails: on fewer, a high kappa can be luck.
import { readFileSync } from "node:fs";
import { QUESTION_NAMES, answerOf, arg, cohenKappa, readJsonl } from "./lib.mjs";

/** RFC 4180 CSV → array of objects keyed by the header row. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows;
  return body.filter((r) => r.some((c) => c !== "")).map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

const ENOUGH = 150;
const load = (path) => new Map((path.endsWith(".csv") ? parseCsv(readFileSync(path, "utf8")) : readJsonl(path)).map((r) => [r.id, r]));

if (process.argv[1]?.endsWith("agreement.mjs")) {
  const [pa, pb] = [arg("a"), arg("b")];
  if (!pa || !pb) {
    console.error("usage: node benchmark/email-triage/agreement.mjs --a=<sheet-A.csv> --b=<sheet-B.csv>");
    process.exit(1);
  }
  const a = load(pa);
  const b = load(pb);
  const candidate = new Map(readJsonl(arg("labels") ?? "benchmark/email-triage/data/boundary.candidate-labels.jsonl").map((l) => [l.id, l]));
  const ids = [...a.keys()].filter((id) => b.has(id) && QUESTION_NAMES.every((q) => answerOf(a.get(id), q) && answerOf(b.get(id), q)));
  console.log(`${ids.length} mails answered by both (of ${a.size} and ${b.size}).\n`);
  console.log("| question | A = B | Cohen's κ (A, B) | A = candidate | B = candidate | answer key? |");
  console.log("|---|---|---|---|---|---|");
  for (const q of QUESTION_NAMES) {
    const xa = ids.map((id) => a.get(id)[q]);
    const xb = ids.map((id) => b.get(id)[q]);
    const xc = ids.map((id) => candidate.get(id)?.[q] ?? null);
    const same = (x, y) => `${((x.filter((v, i) => v === y[i]).length / Math.max(1, ids.length)) * 100).toFixed(1)}%`;
    const k = cohenKappa(xa, xb);
    console.log(`| ${q} | ${same(xa, xb)} | ${k.toFixed(3)} | ${same(xa, xc)} | ${same(xb, xc)} | ${ids.length < ENOUGH ? `no: fewer than ${ENOUGH} mails` : k >= 0.8 ? "yes" : "no"} |`);
  }
  const all = ids.filter((id) => QUESTION_NAMES.every((q) => a.get(id)[q] === b.get(id)[q])).length;
  console.log(`\nAll three the same: ${all} of ${ids.length}. Disagreements to adjudicate: ${ids.length - all}.`);
}
