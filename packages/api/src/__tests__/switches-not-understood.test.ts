import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectFeatureFlags,
  switchesNotUnderstood,
  warnOfSwitchesNotUnderstood,
} from "../ops/feature-flags.js";

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
const empty = collectFeatureFlags(env({}));
const names = [...Object.keys(empty.importTime), ...Object.keys(empty.dynamic)];

describe("switches set to a word nobody reads", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(names)("knows %s", (name) => {
    expect(switchesNotUnderstood(env({ [name]: "ture" }))).toEqual([name]);
    for (const quiet of ["", " ", "false", "off", "0", "no"])
      expect(switchesNotUnderstood(env({ [name]: quiet }))).toEqual([]);
  });

  it("names a switch exactly when its word does not turn it on", () => {
    for (const name of Object.keys(empty.dynamic).filter((key) => !empty.dynamic[key]))
      for (const word of ["true", "on", "yes", "1", "cohort"]) {
        const set = env({ [name]: word });
        const on = collectFeatureFlags(set).dynamic[name];
        expect(switchesNotUnderstood(set), `${name}=${word}`).toEqual(on ? [] : [name]);
      }
    expect(switchesNotUnderstood(env({ TIER_V2_ENABLED: "on" }))).toEqual([]);
    expect(switchesNotUnderstood(env({ TIER_V2_ENABLED: "disabled" }))).toEqual([
      "TIER_V2_ENABLED",
    ]);
  });

  /** The code of packages/api/src without comments, tests and the list itself. */
  const root = join(__dirname, "..");
  const source = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(
      (file) => file.endsWith(".ts") && !/__tests__|feature-flags|[\\/]?scripts[\\/]/.test(file),
    )
    .map((file) => readFileSync(join(root, file), "utf8"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");

  it("knows every switch the source reads", () => {
    const NOT_A_SWITCH_OF_THE_SERVER: Record<string, string> = {
      AGENT_DISABLED: "the code of an answer (routes/automations.ts), not a setting",
      ENABLE_DEMO_USER: "works only in development and tests",
      EMAIL_LIST_TIMING: "a measurement for the cohort; on for everyone means nothing",
      OPENAI_COMPAT_SUPPORTS_TOOLS: "says what a self-hosted model can do",
      RENDER: "set by the host Render itself, never by us",
    };
    const patterns = [
      // By name: *_ENABLED and *_DISABLED, read from env or handed on as a string.
      /(?:env\.|env\["|")([A-Z][A-Z0-9_]*_(?:ENABLED|DISABLED))\b/g,
      // By reader: flagMode("X"), X_FLAG = "X", X_FLAGS = ["X"].
      /flagMode\(\s*"([A-Z0-9_]+)"/g,
      /_FLAGS? = \[?\s*"([A-Z0-9_]+)"/g,
      // By what it is compared with.
      /env\.([A-Z0-9_]+) [=!]== "true"/g,
      /"yes", "on"\]\.includes\(\s*\(process\.env\.([A-Z0-9_]+)/g,
    ];
    const read = new Set(
      patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1] ?? "")),
    );
    expect(read.size).toBeGreaterThan(100);
    const unknown = [...read].filter((name) => !names.includes(name));
    expect(unknown.sort()).toEqual(Object.keys(NOT_A_SWITCH_OF_THE_SERVER).sort());
  });

  it("agrees with every reader that takes only the word true", () => {
    const strict = [...source.matchAll(/\benv\.([A-Z0-9_]+) === "true"(?!\s*\|\|)/g)].flatMap(
      (match) => (match[1] && match[1] in empty.dynamic ? [match[1]] : []),
    );
    expect(strict.length).toBeGreaterThan(5);
    for (const name of strict)
      expect(collectFeatureFlags(env({ [name]: "on" })).dynamic[name], name).toBe(false);
  });

  it("agrees with every reader that also takes the word on", () => {
    const wide = [
      ...source.matchAll(/"yes", "on"\]\.includes\(\s*\(process\.env\.([A-Z0-9_]+)/g),
    ].flatMap((match) => (match[1] && match[1] in empty.dynamic ? [match[1]] : []));
    expect(wide.length).toBeGreaterThan(20);
    for (const name of wide)
      expect(collectFeatureFlags(env({ [name]: "on" })).dynamic[name], name).toBe(true);
  });

  it("says the names in one line, never a value, and nothing when all are understood", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnOfSwitchesNotUnderstood(env({ MAIL_V3: "on", SCREENER_ENABLED: "true" }));
    expect(warn).not.toHaveBeenCalled();
    warnOfSwitchesNotUnderstood(env({ SCREENER_ENABLED: "on", MAIL_V3: "sk-secret" }));
    expect(warn.mock.calls).toEqual([
      ["[CONFIG] value not understood, switch left at its default: MAIL_V3, SCREENER_ENABLED"],
    ]);
  });
});
