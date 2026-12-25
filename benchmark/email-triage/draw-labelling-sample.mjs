#!/usr/bin/env node
// Draws the human labelling sample: 200 mails, stratified by the candidate
// answers and by language, in an order that does not reveal the strata.
// Deterministic: the same inputs give the same sample.
//
//   node benchmark/email-triage/draw-labelling-sample.mjs [--n=200] [--seed=triage-2026]
//
// Writes labelling/sample-ids.json. make-labelling-page.mjs builds the page two
// people label with from it.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { arg, readJsonl } from "./lib.mjs";

const here = "benchmark/email-triage";
const n = Number(arg("n") ?? 200);
const seed = arg("seed") ?? "triage-2026";
const mails = new Map(readJsonl(`${here}/data/boundary.mails.jsonl`).map((m) => [m.id, m]));
const labels = readJsonl(`${here}/data/boundary.candidate-labels.jsonl`);
const rank = (id) => createHash("sha256").update(`${seed}:${id}`).digest("hex");

// Strata: (act, kind, language). Largest-remainder allocation with at least one
// mail from every non-empty stratum, so rare cells (phishing, Chinese) are seen.
const strata = new Map();
for (const l of labels) {
  const key = `${l.act}|${l.kind}|${mails.get(l.id).lang}`;
  strata.set(key, [...(strata.get(key) ?? []), l.id]);
}
const keys = [...strata.keys()].sort();
const quota = new Map(keys.map((k) => [k, 1]));
let left = n - keys.length;
const share = keys.map((k) => ({ k, exact: (strata.get(k).length / labels.length) * left }));
for (const s of share) {
  const take = Math.min(Math.floor(s.exact), strata.get(s.k).length - 1);
  quota.set(s.k, quota.get(s.k) + take);
  left -= take;
}
for (const s of [...share].sort((a, b) => (b.exact % 1) - (a.exact % 1) || a.k.localeCompare(b.k))) {
  if (left === 0) break;
  if (quota.get(s.k) < strata.get(s.k).length) {
    quota.set(s.k, quota.get(s.k) + 1);
    left--;
  }
}
const picked = keys.flatMap((k) =>
  [...strata.get(k)].sort((a, b) => rank(a).localeCompare(rank(b))).slice(0, quota.get(k)),
);
picked.sort((a, b) => rank(`order:${a}`).localeCompare(rank(`order:${b}`)));

writeFileSync(`${here}/labelling/sample-ids.json`, `${JSON.stringify({ seed, n: picked.length, ids: picked }, null, 1)}\n`);
const by = (f) => Object.entries(picked.reduce((c, id) => ((c[f(id)] = (c[f(id)] ?? 0) + 1), c), {})).sort().map(([k, v]) => `${k} ${v}`).join(", ");
const lab = new Map(labels.map((l) => [l.id, l]));
console.log(`${picked.length} mails from ${keys.length} strata`);
console.log(`language: ${by((id) => mails.get(id).lang)}`);
console.log(`act: ${by((id) => lab.get(id).act)}`);
console.log(`kind: ${by((id) => lab.get(id).kind)}`);
console.log(`split: ${by((id) => mails.get(id).split)}`);
