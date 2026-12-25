#!/usr/bin/env node
// Builds labelling/label.html: the 200 mails of the sample in one page that
// works offline, for two people who label without a spreadsheet.
//
//   node benchmark/email-triage/make-labelling-page.mjs
//
// The page holds the mails and nothing about their labels. Its content security
// policy blocks every network request and every script but its own.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseCsv } from "./agreement.mjs";
import { QUESTIONS, readJsonl } from "./lib.mjs";

const here = "benchmark/email-triage";

export function buildPage() {
  const file = (name) => readFileSync(`${here}/labelling/${name}`, "utf8");
  const mails = new Map(readJsonl(`${here}/data/boundary.mails.jsonl`).map((m) => [m.id, m]));
  // Named fields only, so a field added to the data later cannot leak in.
  // `split` and `providerLabels` stay out: a provider's own sorting is a hint.
  const data = JSON.parse(file("sample-ids.json")).ids.map((id) => {
    const { lang, recipient, receivedAt, from, to, cc, subject, body, sender, headers } = mails.get(id);
    const { listId, listUnsubscribe, autoSubmitted, calendarInvite } = headers;
    return { id, lang, recipient, receivedAt, from, to, cc, subject, body, sender, headers: { listId, listUnsubscribe, autoSubmitted, calendarInvite } };
  });
  const style = file("label.css");
  const script = `\nconst QUESTIONS = ${JSON.stringify(QUESTIONS)};\n${parseCsv}\n${file("label.js")}`;
  const hash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
  const parts = {
    CSP: `default-src 'none'; script-src ${hash(script)}; style-src ${hash(style)}; base-uri 'none'; form-action 'none'`,
    STYLE: style,
    // "<" escaped, so mail text can never close the script element.
    DATA: JSON.stringify(data).replace(/</g, "\\u003c"),
    SCRIPT: script,
  };
  return file("label.template.html").replace(/__(CSP|STYLE|DATA|SCRIPT)__/g, (_, name) => parts[name]);
}

if (process.argv[1]?.endsWith("make-labelling-page.mjs")) {
  const page = buildPage();
  writeFileSync(`${here}/labelling/label.html`, page);
  console.log(`${here}/labelling/label.html: ${Math.round(page.length / 1024)} KB`);
}
