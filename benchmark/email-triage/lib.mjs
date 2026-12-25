// Shared definitions for the email triage benchmark. No dependencies.
import { readFileSync } from "node:fs";

export const QUESTIONS = {
  act: ["within_24h", "later", "never"],
  kind: ["personal", "scheduling", "record", "reading", "promotion", "phishing"],
  reply: ["yes", "no"],
};
export const QUESTION_NAMES = Object.keys(QUESTIONS);

/** One JSON object per line; blank lines ignored. */
export function readJsonl(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, i) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`${path}:${i + 1}: not JSON`);
      }
    });
}

/** `--name=value` or undefined. */
export function arg(name) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? undefined : hit.slice(name.length + 3);
}

/** A valid answer for a question, or null (a missing or unknown answer scores as wrong). */
export function answerOf(row, question) {
  const value = row?.[question];
  return typeof value === "string" && QUESTIONS[question].includes(value) ? value : null;
}

/**
 * A mapping file projects the three answers onto a product's folders:
 *   { "name": …, "folders": […], "default": "…",
 *     "rules": [ { "when": { "kind": ["phishing"] }, "folder": "…" }, … ] }
 * The first rule whose `when` matches decides. A `when` key lists the accepted
 * answers for that question; a question that is not listed accepts anything.
 */
export function folderOf(mapping, answers) {
  for (const rule of mapping.rules) {
    const ok = Object.entries(rule.when).every(([q, accepted]) => accepted.includes(answers[q]));
    if (ok) return rule.folder;
  }
  return mapping.default;
}

export function checkMapping(mapping) {
  const problems = [];
  const folders = new Set(mapping.folders ?? []);
  if (!folders.has(mapping.default)) problems.push(`default folder ${mapping.default} not in folders`);
  for (const [i, rule] of (mapping.rules ?? []).entries()) {
    if (!folders.has(rule.folder)) problems.push(`rule ${i}: unknown folder ${rule.folder}`);
    for (const [q, accepted] of Object.entries(rule.when ?? {})) {
      if (!QUESTIONS[q]) problems.push(`rule ${i}: unknown question ${q}`);
      else for (const a of accepted) if (!QUESTIONS[q].includes(a)) problems.push(`rule ${i}: unknown answer ${q}=${a}`);
    }
  }
  return problems;
}

/** Cohen's kappa for two raters over the same items (null = not answered, its own category). */
export function cohenKappa(a, b) {
  const n = a.length;
  if (n === 0) return Number.NaN;
  const cats = [...new Set([...a, ...b].map(String))];
  const agree = a.filter((x, i) => String(x) === String(b[i])).length / n;
  let chance = 0;
  for (const c of cats) {
    chance += (a.filter((x) => String(x) === c).length / n) * (b.filter((x) => String(x) === c).length / n);
  }
  return chance === 1 ? 1 : (agree - chance) / (1 - chance);
}

/** The first JSON object in the answer; unknown values are dropped (they score as wrong). */
export function parseAnswer(text) {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return {};
  try {
    const raw = JSON.parse(m[0]);
    return Object.fromEntries(QUESTION_NAMES.map((q) => [q, answerOf(raw, q)]).filter(([, v]) => v !== null));
  } catch {
    return {};
  }
}

export const pct = (hit, n) => (n === 0 ? "—" : `${((hit / n) * 100).toFixed(1)}%`);
