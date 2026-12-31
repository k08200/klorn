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

  it("the report agrees with every reader that takes only the word true", () => {
    const root = join(__dirname, "..");
    const source = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.includes("__tests__"))
      .filter((file) => !file.includes("feature-flags"))
      .map((file) => readFileSync(join(root, file), "utf8"))
      .join("\n");
    const strict = [...source.matchAll(/\benv\.([A-Z0-9_]+) === "true"(?!\s*\|\|)/g)].flatMap(
      (match) => (match[1] && match[1] in empty.dynamic ? [match[1]] : []),
    );
    expect(strict.length).toBeGreaterThan(5);
    for (const name of strict)
      expect(collectFeatureFlags(env({ [name]: "on" })).dynamic[name], name).toBe(false);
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
