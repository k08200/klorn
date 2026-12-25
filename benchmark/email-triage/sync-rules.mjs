#!/usr/bin/env node
// Copies rules.md, the one text of the three questions, into the places that
// show it: the standard, the prompt and the labelling instructions.
//
//   node benchmark/email-triage/sync-rules.mjs
import { readFileSync, writeFileSync } from "node:fs";

export const RULE_COPIES = [
  "docs/benchmark/email-triage-standard.md",
  "benchmark/email-triage/prompt.md",
  "benchmark/email-triage/labelling/INSTRUCTIONS.md",
];

export function withRules(text) {
  const rules = readFileSync("benchmark/email-triage/rules.md", "utf8");
  const block = /(<!-- rules:start[^>]*-->\n)[\s\S]*?(<!-- rules:end -->)/;
  if (!block.test(text)) throw new Error("no rules block");
  return text.replace(block, (_, start, end) => `${start}${rules}${end}`);
}

if (process.argv[1]?.endsWith("sync-rules.mjs")) {
  for (const path of RULE_COPIES) writeFileSync(path, withRules(readFileSync(path, "utf8")));
}
