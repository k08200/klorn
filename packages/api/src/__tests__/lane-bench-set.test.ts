import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  itemDefects,
  type LaneBenchItem,
  parseLaneBenchSet,
  setCoverage,
  snippetOf,
  toClassifiableEmail,
  toFactsInput,
  toJudgeContext,
  toRelationship,
} from "../eval-v3/lane-bench.js";
import { judgeLaneKeyword } from "../eval-v3/lane-runner.js";
import { LANES, summarizeLanes } from "../eval-v3/metrics.js";
import { isFirstContact } from "../judge/v3/policy.js";

const set = parseLaneBenchSet(
  JSON.parse(readFileSync(resolve(__dirname, "../../eval/lane-bench-v1.json"), "utf8")),
);
const coverage = setCoverage(set.items);

describe("lane-bench-v1.json", () => {
  it("parses with no defect and matches its own count", () => {
    expect(set.items.length).toBe(set.metadata.count);
    expect(set.metadata.standard).toMatch(/^\d+\.\d+$/);
  });

  it("has at least 150 items in every lane", () => {
    for (const lane of LANES) expect(coverage.byLane[lane] ?? 0, lane).toBeGreaterThanOrEqual(150);
  });

  it("has at least 40 items on every lane boundary", () => {
    const pairs = LANES.flatMap((a, i) => LANES.slice(i + 1).map((b) => `${a}|${b}`));
    expect(pairs).toHaveLength(10);
    for (const pair of pairs) {
      expect(coverage.byBoundary[pair] ?? 0, pair).toBeGreaterThanOrEqual(40);
    }
  });

  it("covers English, Korean and Chinese, Korean and English first", () => {
    const { en = 0, ko = 0, zh = 0 } = coverage.byLang;
    expect(en / coverage.total).toBeGreaterThan(0.3);
    expect(ko / coverage.total).toBeGreaterThan(0.3);
    expect(zh / coverage.total).toBeGreaterThan(0.12);
  });

  it("holds out 25–35% of every lane", () => {
    for (const lane of LANES) {
      const pool = set.items.filter((i) => i.gold === lane);
      const held = pool.filter((i) => i.split === "heldout").length / pool.length;
      expect(held, lane).toBeGreaterThan(0.25);
      expect(held, lane).toBeLessThan(0.35);
    }
  });

  it("uses every sender relationship and difficulty", () => {
    for (const k of ["vip", "known_contact", "known_service", "first_contact"]) {
      expect(coverage.byRelationship[k] ?? 0, k).toBeGreaterThan(20);
    }
    for (const k of ["easy", "medium", "hard"]) {
      expect(coverage.byDifficulty[k] ?? 0, k).toBeGreaterThan(100);
    }
  });

  it("has no two items with the same sender and subject", () => {
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const i of set.items) {
      const key = `${i.from}\u0000${i.subject}\u0000${snippetOf(i.body)}`;
      const first = seen.get(key);
      if (first) dupes.push(`${first} = ${i.id}`);
      seen.set(key, i.id);
    }
    expect(dupes).toEqual([]);
  });
});

describe("itemDefects", () => {
  const good = set.items.find((i) => i.rule === "P1") as LaneBenchItem;

  it("accepts a committed item", () => {
    expect(itemDefects(good)).toEqual([]);
  });

  it("rejects a gold lane the cited rule does not give", () => {
    expect(itemDefects({ ...good, gold: "INFO" })).toContain("rule P1 gives PUSH, gold is INFO");
  });

  it("rejects P3 from a first contact or a failed DMARC", () => {
    const p3 = { ...good, rule: "P3" as const };
    expect(
      itemDefects({ ...p3, context: { ...good.context, relationship: "first_contact" } }),
    ).toContain("P3 needs a known_service or vip sender");
    expect(
      itemDefects({ ...p3, context: { ...good.context, relationship: "vip", auth: "fail" } }),
    ).toContain("P3 cannot have auth fail");
  });

  it("rejects a pin without U2 and a U2 whose gold is not the pin", () => {
    expect(itemDefects({ ...good, context: { ...good.context, pinnedLane: "PUSH" } })).toContain(
      "pinnedLane is set but the rule is not U2",
    );
    expect(
      itemDefects({ ...good, rule: "U2", context: { ...good.context, pinnedLane: "INFO" } }),
    ).toContain("U2: gold must equal context.pinnedLane");
  });

  it("rejects a floating time and an unknown boundary", () => {
    expect(itemDefects({ ...good, receivedAt: "2026-11-16T14:00:00" })).toContain(
      "receivedAt: not ISO-8601 with an offset",
    );
    expect(itemDefects({ ...good, boundary: "QUEUE|PUSH" })).toContain(
      "boundary: not a lane pair in LANES order",
    );
  });
});

describe("adapters", () => {
  const byRel = (rel: string) =>
    set.items.find((i) => i.context.relationship === rel && !i.context.pinnedLane) as LaneBenchItem;

  it("gives the v2 judge the mail as ingest does, judged on arrival", () => {
    const item = byRel("known_contact");
    const email = toClassifiableEmail(item);
    expect(email.snippet?.length).toBeLessThanOrEqual(200);
    expect(email.body).toBe(item.body);
    expect(email.hasListUnsubscribe).toBe(item.headers.listUnsubscribe);
    expect(toJudgeContext(item).now?.toISOString()).toBe(new Date(item.receivedAt).toISOString());
  });

  it("never renders the absence of history as a sender fact", () => {
    expect(toJudgeContext(byRel("first_contact")).senderFacts).toBeNull();
    expect(toJudgeContext(byRel("vip")).senderFacts?.interaction?.emailCount).toBeGreaterThan(0);
  });

  it("maps each stated relationship onto the bar the v3 policy reads", () => {
    const at = (i: LaneBenchItem) => new Date(i.receivedAt);
    const first = byRel("first_contact");
    const service = byRel("known_service");
    const contact = byRel("known_contact");
    const vip = byRel("vip");
    expect(isFirstContact(toRelationship(first), null, at(first))).toBe(true);
    expect(isFirstContact(toRelationship(service), true, at(service))).toBe(false);
    expect(isFirstContact(toRelationship(contact), true, at(contact))).toBe(false);
    expect(toRelationship(service).sentCount).toBe(0);
    expect(toRelationship(vip).vip).toBe(true);
    expect(toRelationship(contact).vip).toBe(false);
  });

  it("passes headers and the user's own address to the facts extractor", () => {
    const item = set.items.find((i) => i.headers.calendarInvite) as LaneBenchItem;
    const input = toFactsInput(item);
    expect(input.hasCalendarInvite).toBe(true);
    expect(input.userAddresses).toHaveLength(1);
    expect(input.userRepliedAfter).toBeNull();
  });
});

describe("the no-LLM pipeline on the benchmark", () => {
  // Deterministic: the front and the keyword fallback, i.e. production with the
  // model down. Report-only numbers live in docs/judge; this pins the two
  // safety facts and keeps the runner wired to the set.
  const rows = set.items.map((item) => judgeLaneKeyword(item));
  const summary = summarizeLanes(rows);

  it("scores every item and honours every pin", () => {
    expect(rows).toHaveLength(set.items.length);
    for (const item of set.items.filter((i) => i.rule === "U2")) {
      expect(rows.find((r) => r.id === item.id)?.predicted, item.id).toBe(item.gold);
    }
  });

  it("beats filing everything in QUEUE, which scores 0 by definition", () => {
    expect(summarizeLanes(rows.map((r) => ({ ...r, predicted: "QUEUE" as const }))).score).toBe(0);
    expect(summary.score).toBeGreaterThan(0);
  });
});

describe("lane-bench-fresh-urgent-1", () => {
  it("parses, is held-out, synthetic, and has the composition it was ordered with", async () => {
    const { readFileSync } = await import("node:fs");
    const { parseLaneBenchSet } = await import("../eval-v3/lane-bench.js");
    const set = parseLaneBenchSet(
      JSON.parse(readFileSync("eval/lane-bench-fresh-urgent-1.json", "utf8")),
    );
    expect(set.items).toHaveLength(72);
    expect(set.items.every((i) => i.split === "heldout" && i.id.startsWith("fu-"))).toBe(true);
    expect(set.items.filter((i) => i.gold === "PUSH")).toHaveLength(30);
    const phishing = set.items.filter((i) => i.rule === "F1");
    expect(phishing).toHaveLength(12);
    expect(phishing.every((i) => i.context.auth === "pass")).toBe(true);
    for (const i of set.items) expect(/@[^>\s]*\.example>?$/.test(i.from.trim()), i.id).toBe(true);
  });
});

describe("the blind v3.5 development sets", () => {
  it.each([
    ["lane-bench-scam-dressed-1", 72, "sc-", { F1: 42 }],
    ["lane-bench-urgent-zh-1", 60, "zu-", { P1: 12, P2: 12, P3: 12, F1: 4 }],
    ["lane-bench-failed-check-1", 48, "af-", { F1: 12, I5: 8 }],
  ] as const)("%s parses and has the composition it was ordered with", async (name, n, prefix, rules) => {
    const { readFileSync } = await import("node:fs");
    const { parseLaneBenchSet } = await import("../eval-v3/lane-bench.js");
    const { items } = parseLaneBenchSet(JSON.parse(readFileSync(`eval/${name}.json`, "utf8")));
    expect(items).toHaveLength(n);
    expect(items.every((i) => i.split === "dev" && i.id.startsWith(prefix))).toBe(true);
    for (const [rule, count] of Object.entries(rules)) {
      expect(
        items.filter((i) => i.rule === rule),
        rule,
      ).toHaveLength(count);
    }
  });
});

describe("lane-bench-scam-zh-blind-2", () => {
  it("parses, is held-out and has the composition it was ordered with", async () => {
    const { readFileSync } = await import("node:fs");
    const { parseLaneBenchSet } = await import("../eval-v3/lane-bench.js");
    const { items } = parseLaneBenchSet(
      JSON.parse(readFileSync("eval/lane-bench-scam-zh-blind-2.json", "utf8")),
    );
    expect(items).toHaveLength(90);
    expect(items.every((i) => i.split === "heldout" && i.id.startsWith("bc-"))).toBe(true);
    expect(items.filter((i) => i.rule === "F1")).toHaveLength(30);
    expect(items.filter((i) => i.gold === "PUSH")).toHaveLength(22);
  });
});

describe("the blind account-alert sets", () => {
  it.each([
    ["lane-bench-alerts-a", "aa-", "dev"],
    ["lane-bench-alerts-b", "ab-", "heldout"],
  ])("%s parses and has the composition it was ordered with", async (name, prefix, split) => {
    const { readFileSync } = await import("node:fs");
    const { parseLaneBenchSet } = await import("../eval-v3/lane-bench.js");
    const { items } = parseLaneBenchSet(JSON.parse(readFileSync(`eval/${name}.json`, "utf8")));
    expect(items).toHaveLength(105);
    expect(items.every((i) => i.split === split && i.id.startsWith(prefix))).toBe(true);
    const count = (rule: string) => items.filter((i) => i.rule === rule).length;
    expect([count("P3"), count("F1"), count("Q6"), count("S2")]).toEqual([27, 21, 9, 9]);
  });
});
