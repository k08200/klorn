/**
 * Learned rules are mined only from what the USER corrected (epic #1844, was
 * #712). The miner used to take any row whose reason text starts with "Manual
 * override". That text is for display: a model verdict stores the model's own
 * words as its reason, so mail that talks the model into writing it could
 * count as the user's correction (GHSA-cxc5-fmqv-pxv6, fixed elsewhere by
 * isManualOverride). The real miner runs here over an in-memory database that
 * evaluates its `where`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/fake-db.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => dbHolder.current as FakeDb);
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { manualOverrideReason } from "../judge/tiers.js";
import { recomputeLearnedRules } from "../learning/learned-rule-store.js";

const USER = "user-1";

function world(row: { isManualOverride: boolean; agentTierSetAt?: Date }): void {
  const now = Date.now();
  const at = (i: number) => new Date(now - (i + 1) * 60_000);
  const rows = [0, 1, 2, 3].map((i) => i);
  dbHolder.current = createFakeDb({
    emailMessage: rows.map((i) => ({
      id: `m${i}`,
      userId: USER,
      gmailId: `g${i}`,
      from: `Sender ${i} <person${i}@news.acme.example>`,
      subject: `Weekly digest ${i}`,
      labels: [],
      receivedAt: at(i),
    })),
    attentionItem: rows.map((i) => ({
      id: `item${i}`,
      userId: USER,
      source: "EMAIL",
      sourceId: `m${i}`,
      status: "OPEN",
      tier: "SILENT",
      tierReason: manualOverrideReason("SILENT"),
      isManualOverride: row.isManualOverride,
      agentTierSetAt: row.agentTierSetAt ?? null,
      createdAt: at(i),
      updatedAt: at(i),
    })),
    learnedRule: [],
  });
}

const minedRules = () => (dbHolder.current as FakeDb).tables.learnedRule ?? [];

beforeEach(() => {
  dbHolder.current = null;
});

describe("recomputeLearnedRules", () => {
  it("control: the user's own corrections are mined", async () => {
    world({ isManualOverride: true });
    await recomputeLearnedRules(USER);
    expect(minedRules()).toContainEqual(
      expect.objectContaining({ value: "news.acme.example", tier: "SILENT" }),
    );
  });

  it("a model reason that claims to be a manual override is not the user's correction", async () => {
    world({ isManualOverride: false });
    await recomputeLearnedRules(USER);
    expect(minedRules()).toEqual([]);
  });

  it("nor is a row an agent tool placed, whatever else it carries", async () => {
    world({ isManualOverride: true, agentTierSetAt: new Date() });
    await recomputeLearnedRules(USER);
    expect(minedRules()).toEqual([]);
  });
});
