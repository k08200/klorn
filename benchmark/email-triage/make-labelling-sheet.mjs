#!/usr/bin/env node
// Draws the human labelling sample: 200 mails, stratified by the candidate
// answers and by language, in an order that does not reveal the strata.
// Deterministic: the same inputs give the same sheet.
//
//   node benchmark/email-triage/make-labelling-sheet.mjs [--n=200] [--seed=triage-2026]
//
// Writes labelling/sheet-A.csv and sheet-B.csv (identical, one per labeler; the
// candidate answers are NOT in them) and labelling/sample-ids.json.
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

const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
const header = ["no", "id", "language", "recipient", "received", "sender_relationship", "sender_authentication", "list_unsubscribe", "from", "subject", "body", "act", "kind", "reply", "unsure", "note"];
const rows = picked.map((id, i) => {
  const m = mails.get(id);
  return [i + 1, id, m.lang, `${m.recipient.address} (${m.recipient.role})`, m.receivedAt, m.sender.relationship, m.sender.authentication, m.headers.listUnsubscribe, m.from, m.subject, m.body, "", "", "", "", ""];
});
const csv = `${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
// A BOM so spreadsheet apps open Korean and Chinese text correctly.
for (const who of ["A", "B"]) writeFileSync(`${here}/labelling/sheet-${who}.csv`, `\uFEFF${csv}`);
writeFileSync(`${here}/labelling/sample-ids.json`, `${JSON.stringify({ seed, n: picked.length, ids: picked }, null, 1)}\n`);
const by = (f) => Object.entries(picked.reduce((c, id) => ((c[f(id)] = (c[f(id)] ?? 0) + 1), c), {})).sort().map(([k, v]) => `${k} ${v}`).join(", ");
const lab = new Map(labels.map((l) => [l.id, l]));
console.log(`${picked.length} mails from ${keys.length} strata`);
console.log(`language: ${by((id) => mails.get(id).lang)}`);
console.log(`act: ${by((id) => lab.get(id).act)}`);
console.log(`kind: ${by((id) => lab.get(id).kind)}`);
console.log(`split: ${by((id) => mails.get(id).split)}`);
