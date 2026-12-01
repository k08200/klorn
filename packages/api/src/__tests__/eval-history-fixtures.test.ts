/**
 * The judge eval fixtures can only contain sender history production can build:
 * lanes the user chose (epic #1844, was #712). Fixtures skip the query that
 * enforces it, so one left over from before would score the judge on evidence
 * it never sees.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const evalDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "eval");

interface Item {
  id?: string;
  context?: {
    senderPrior?: { tier: string; count: number; kind: string } | null;
    senderFacts?: { tierHistory?: Record<string, number>; manualOverrides?: number } | null;
  };
}

describe("sender history in the eval fixtures", () => {
  for (const file of ["real-eval-set.json", "judge-context-eval-set.json"]) {
    const parsed = JSON.parse(readFileSync(join(evalDir, file), "utf8"));
    const items: Item[] = Array.isArray(parsed) ? parsed : (parsed.items ?? parsed.emails);

    it(`${file}: every lane counted is one the user chose, and agrees with the prior`, () => {
      expect(items.length).toBeGreaterThan(0);
      for (const { id, context } of items) {
        const prior = context?.senderPrior;
        const facts = context?.senderFacts;
        const counts = Object.values(facts?.tierHistory ?? {});
        const total = counts.reduce((sum, count) => sum + count, 0);
        expect(facts?.manualOverrides ?? 0, `${id} manualOverrides`).toBe(total);
        if (!prior) continue;
        expect(prior.kind, `${id} prior`).toBe("override");
        expect(facts?.tierHistory?.[prior.tier] ?? 0, `${id} prior count`).toBe(prior.count);
      }
    });
  }
});
