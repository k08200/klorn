/** "What used most" names the kind of work each module gives its AI calls (billing/usage-person.ts). */

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { workOfFeature } from "../billing/usage-person.js";

const SRC = new URL("../", import.meta.url);
const WORK = /\bwork: "(sorting|summaries|chat|drafts|agent)"/g;

const modules = readdirSync(SRC, { recursive: true })
  .map(String)
  .filter((path) => path.endsWith(".ts") && !path.startsWith("__tests__"))
  .flatMap((path) => {
    const works = [...readFileSync(new URL(path, SRC), "utf8").matchAll(WORK)].map((m) => m[1]);
    return works.length ? [{ feature: path.slice(0, -3), works: [...new Set(works)] }] : [];
  });

describe("the kind of work behind a ledger row", () => {
  it("has modules to look at", () => {
    expect(modules.length).toBeGreaterThan(15);
  });

  it.each(modules)("$feature", ({ feature, works }) => {
    expect(works).toEqual([workOfFeature(feature)]);
  });

  it("is unknown for a row without a module, and for a module nobody listed", () => {
    expect(workOfFeature(null)).toBeNull();
    expect(workOfFeature("ops/health")).toBeNull();
  });
});
