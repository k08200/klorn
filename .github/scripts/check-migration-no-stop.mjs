#!/usr/bin/env node
/**
 * No-stop migration guard.
 *
 * In an update without a stop the new version migrates the database while the
 * old one still answers users, so the old code must work with the new schema.
 * Dropping or renaming something it still reads breaks it. This check refuses
 * such a migration unless its migration.sql says that it needs a planned stop:
 *
 *   -- planned-stop: the old version still reads this column
 *
 * The usual way without a stop is two updates: first the code stops using the
 * column, in a later update a migration drops it. That second migration is safe,
 * but only a person can know it, so it carries the mark or is reviewed.
 *
 *   node .github/scripts/check-migration-no-stop.mjs <base commit> [--for-switch]
 *
 * Looks at the migrations added or changed since <base>. Exit 0: fine. Exit 1: a
 * migration needs the mark. With --for-switch (before a no-stop update) a marked
 * migration is refused too, with exit 3: that update needs a planned stop.
 *
 * It reads words, not meaning: it cannot see a data rewrite the old code does not
 * understand, or an index build that holds a table for minutes.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MARK = /^[ \t]*--[ \t]*planned-stop:[ \t]*(\S.{9,})$/im;
const NAME = String.raw`(?:"[^"]+"|\w+)(?:\s*\.\s*(?:"[^"]+"|\w+))?`;
const bare = (name) => name.split(".").pop().trim().replace(/"/g, "").toLowerCase();

/** SQL without comments, and with every text literal emptied. Quoted names stay. */
export function withoutCommentsAndText(sql) {
  return sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"[^"]*"/g, (part) =>
    part.startsWith('"') ? part : part.startsWith("'") ? "''" : " ",
  );
}

/** Commas outside brackets split the actions of one ALTER TABLE. */
function actions(text) {
  const out = [""];
  let depth = 0;
  for (const c of text) {
    if (c === "(") depth += 1;
    if (c === ")") depth -= 1;
    if (c === "," && depth === 0) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((a) => a.trim());
}

/** What the version before this migration may not survive. Empty: nothing found. */
export function findings(sql) {
  const statements = withoutCommentsAndText(sql)
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const newTables = new Set();
  const newColumns = new Set();
  const found = [];
  for (const s of statements) {
    const created = s.match(new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?(${NAME})`, "i"));
    if (created) {
      newTables.add(bare(created[1]));
      continue;
    }
    const dropped = s.match(/\bDROP (TABLE|TYPE|VIEW|MATERIALIZED VIEW|SCHEMA|FUNCTION|SEQUENCE)\b/i);
    if (dropped && !/^ALTER TABLE/i.test(s)) found.push(`drops a ${dropped[1].toLowerCase()}`);
    if (/\bDROP INDEX\b/i.test(s)) found.push("drops an index (an upsert may need it)");
    if (/^ALTER (?!TABLE\b)\w+ .*\bRENAME\b/i.test(s)) found.push("renames something");

    const unique = s.match(
      new RegExp(
        `CREATE UNIQUE INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?(?:${NAME} )?ON (?:ONLY )?(${NAME})\\s*(?:USING \\w+ )?\\((.*?)\\)`,
        "i",
      ),
    );
    if (unique && !newTables.has(bare(unique[1]))) {
      const columns = unique[2].split(",").map((c) => bare(c.trim().split(" ")[0]));
      if (!columns.some((c) => newColumns.has(`${bare(unique[1])}.${c}`)))
        found.push("adds a unique rule on columns the old version already writes");
    }

    const alter = s.match(new RegExp(`ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${NAME}) (.*)$`, "i"));
    if (!alter || newTables.has(bare(alter[1]))) continue;
    const table = bare(alter[1]);
    for (const a of actions(alter[2])) {
      const add = a.match(new RegExp(`^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(${NAME}) `, "i"));
      if (add && !/^ADD (CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)\b/i.test(a)) {
        newColumns.add(`${table}.${bare(add[1])}`);
        if (/\bNOT NULL\b/i.test(a) && !/\b(DEFAULT|GENERATED|SERIAL|BIGSERIAL)\b/i.test(a))
          found.push("adds a required column without a default");
        continue;
      }
      if (/^RENAME\b/i.test(a)) found.push("renames something");
      else if (/^DROP CONSTRAINT\b/i.test(a)) found.push("drops a constraint (an upsert may need it)");
      else if (/^DROP\b/i.test(a)) found.push("drops a column");
      else if (/^ADD (?:CONSTRAINT .*?)?\b(PRIMARY KEY|UNIQUE|CHECK|EXCLUDE)\b/i.test(a))
        found.push("adds a rule the old version may break");
      else if (/^ALTER\b/i.test(a)) {
        const column = a.match(new RegExp(`^ALTER (?:COLUMN )?(${NAME}) `, "i"));
        if (column && newColumns.has(`${table}.${bare(column[1])}`)) continue;
        if (/\bTYPE\b/i.test(a)) found.push("changes a column's type");
        if (/\bSET NOT NULL\b/i.test(a)) found.push("makes a column required");
        if (/\bDROP DEFAULT\b/i.test(a)) found.push("takes a default away");
      }
    }
  }
  return [...new Set(found)];
}

export const plannedStop = (sql) => sql.match(MARK)?.[1].trim() ?? null;

function main() {
  const [base, mode] = process.argv.slice(2);
  if (!base || (mode && mode !== "--for-switch")) {
    console.error("usage: check-migration-no-stop.mjs <base commit> [--for-switch]");
    process.exit(2);
  }
  const files = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=d", base, "HEAD", "--", "packages/api/prisma/migrations"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter((f) => f.endsWith("/migration.sql"));
  let refused = false;
  let stop = false;
  for (const file of files) {
    const sql = readFileSync(file, "utf8");
    const why = findings(sql);
    const mark = plannedStop(sql);
    const name = file.split("/").at(-2);
    if (mark) {
      stop = true;
      console.log(`planned stop: ${name}: ${mark}`);
    } else if (why.length > 0) {
      refused = true;
      console.log(
        `::error file=${file}::${name} ${why.join("; ")}. The version before it still runs while it is applied. Do it in two updates, or write "-- planned-stop: <why>" in the file.`,
      );
    } else console.log(`fits a no-stop update: ${name}`);
  }
  if (files.length === 0) console.log("no new migration");
  if (refused) process.exit(1);
  if (stop && mode) process.exit(3);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
