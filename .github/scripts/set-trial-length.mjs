#!/usr/bin/env node
/**
 * The length of the trial of Pro stands in one place: the default of
 * PRO_TRIAL_DAYS in packages/api/src/config.ts. The public pages are static, so
 * they carry it written out, in elements marked data-trial.
 *
 *   node .github/scripts/set-trial-length.mjs        checks that they agree (CI)
 *   node .github/scripts/set-trial-length.mjs 30     changes the default and every page
 *
 * Do not set another PRO_TRIAL_DAYS on a server: the pages would promise the
 * default. Change the default here instead.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const CONFIG = "packages/api/src/config.ts";
const DEFAULT = /(intEnv\("PRO_TRIAL_DAYS", )(\d+)(\))/;
const MARK = /(<span data-trial>)([^<]*)(<\/span>)/g;
const MONTH = 30;

const WORDS = {
  en: (days) => (days === MONTH ? "one month" : `${days} days`),
  ko: (days) => (days === MONTH ? "한 달" : `${days}일`),
  zh: (days) => (days === MONTH ? "一个月" : `${days} 天`),
};

const config = readFileSync(CONFIG, "utf8");
const current = config.match(DEFAULT);
if (!current) throw new Error(`${CONFIG}: no default for PRO_TRIAL_DAYS`);

const asked = process.argv[2];
if (asked !== undefined && !/^[1-9]\d?$/.test(asked)) {
  throw new Error("the length is a whole number of days, 1 to 99");
}
const days = Number(asked ?? current[2]);
if (asked !== undefined) {
  writeFileSync(CONFIG, config.replace(DEFAULT, (_all, open, _old, close) => open + days + close));
}

const wrong = [];
let marks = 0;
for (const file of readdirSync("website", { recursive: true })) {
  if (!file.endsWith(".html")) continue;
  const page = `website/${file}`;
  const html = readFileSync(page, "utf8");
  const lang = html.match(/<html[^>]*\blang="(\w+)/)?.[1];
  const words = (WORDS[lang] ?? WORDS.en)(days);
  const next = html.replace(MARK, (_all, open, text, close) => {
    marks += 1;
    if (text !== words) wrong.push(`${page}: says "${text}", not "${words}"`);
    return open + words + close;
  });
  if (asked !== undefined && next !== html) writeFileSync(page, next);
}
if (marks === 0) wrong.push("no page carries data-trial");
if (asked === undefined && wrong.length > 0) {
  console.error(wrong.join("\n"));
  process.exit(1);
}
console.log(`trial length: ${days} days in ${marks} places.`);
