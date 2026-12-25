/**
 * The `v3` block's DUE_HORIZON fields (judge/v3/item-wire.ts): absent while
 * the flag is off (the block keeps its exact earlier shape); while it is on,
 * `due` / `dueBucket` / `dueEvidence` / `dueSource` / `dueDays` from the first
 * source that has a deadline, bucketed in the user's zone.
 */

import { describe, expect, it } from "vitest";
import { NO_DUE_INPUTS } from "../judge/v3/due-source.js";
import { UNDECIDED_V3_ROW, type V3ItemRow, v3ItemWire } from "../judge/v3/item-wire.js";

// Wednesday 2026-12-16 15:00 KST.
const NOW = new Date("2026-12-16T06:00:00.000Z");
const SEOUL = "Asia/Seoul";

const decided = (over: Partial<V3ItemRow> = {}): V3ItemRow => ({
  ...UNDECIDED_V3_ROW,
  tier: "QUEUE",
  v3PolicyVersion: "v3.1",
  v3Due: new Date("2026-12-17T03:00:00.000Z"), // tomorrow 12:00 KST
  v3Decision: {
    reasons: [
      { code: "kind", params: { kind: "request", tier: "QUEUE" } },
      { code: "ask_due_soon", evidence: "by noon tomorrow", params: { askKind: "reply" } },
    ],
  },
  ...over,
});

const wire = (row: V3ItemRow, due?: Parameters<typeof v3ItemWire>[1]["due"]) =>
  v3ItemWire(row, { rank: null, subject: "Contract", now: NOW, ...(due ? { due } : {}) });

describe("v3ItemWire — DUE_HORIZON off", () => {
  it("adds no due field at all", () => {
    const block = wire(decided());
    expect(Object.keys(block).sort()).toEqual(
      ["due", "held", "policyVersion", "rank", "reasons", "threadTurn"].sort(),
    );
    expect(block.due).toBe("2026-12-17T03:00:00.000Z");
  });
});

describe("v3ItemWire — DUE_HORIZON on", () => {
  it("a decided v3Due wins, quoted from the reason that read it", () => {
    const block = wire(decided(), {
      inputs: {
        ask: { at: new Date("2026-12-16T09:00:00Z"), evidence: "today" },
        commitment: null,
      },
      timeZone: SEOUL,
    });
    expect(block).toMatchObject({
      due: "2026-12-17T03:00:00.000Z",
      dueBucket: "within24h",
      dueEvidence: "by noon tomorrow",
      dueSource: "decision",
      dueDays: 1,
    });
  });

  it("an estimate that has passed is still today; a written hour is overdue", () => {
    const bucket = (at: string, evidence: string) =>
      wire(
        { ...UNDECIDED_V3_ROW, tier: "PUSH" },
        { inputs: { ask: { at: new Date(at), evidence }, commitment: null }, timeZone: SEOUL },
      ).dueBucket;
    // NOW is 15:00 in Seoul.
    expect(bucket("2026-12-16T05:00:00Z", "we are waiting for you right now")).toBe("today");
    expect(bucket("2026-12-16T05:00:00Z", "오늘 오후 2시까지")).toBe("overdue");
    expect(bucket("2026-12-15T05:00:00Z", "right now")).toBe("overdue");
  });

  it("says whether the mail's words give the hour", () => {
    const known = (at: string, evidence: string | null, row = UNDECIDED_V3_ROW) =>
      wire(
        { ...row, tier: "QUEUE" },
        { inputs: { ask: { at: new Date(at), evidence }, commitment: null }, timeZone: SEOUL },
      ).dueTimeKnown;
    expect(known("2026-12-16T09:00:00Z", "오늘 오후 6시까지")).toBe(true);
    // A day-end default beside a written hour, or beside none, and an estimate.
    expect(known("2026-12-16T14:59:00Z", "by 6pm today")).toBe(false);
    expect(known("2026-12-16T14:59:00Z", "please reply today")).toBe(false);
    expect(known("2026-12-16T07:07:00Z", "within the hour")).toBe(false);
    expect(known("2026-12-16T09:00:00Z", null)).toBe(false);
    // The decision's quote leaves the hour out; the facts' words for the same due have it.
    const decision = decided({
      v3Decision: { reasons: [{ code: "ask", evidence: "send it over", params: {} }] },
    });
    expect(known("2026-12-17T03:00:00.000Z", "by noon tomorrow", decision)).toBe(true);
    expect(known("2026-12-16T03:00:00.000Z", "by noon today", decision)).toBe(false);
  });

  it("an ask's due on mail v3 never decided, with the ask's quote", () => {
    const block = wire(
      { ...UNDECIDED_V3_ROW, tier: "QUEUE" },
      {
        inputs: {
          ask: { at: new Date("2026-12-18T09:00:00Z"), evidence: "금요일까지 회신 부탁" },
          commitment: { at: new Date("2026-12-17T00:00:00Z"), evidence: "later source" },
        },
        timeZone: SEOUL,
      },
    );
    expect(block).toMatchObject({
      policyVersion: null,
      reasons: [],
      due: "2026-12-18T09:00:00.000Z",
      dueBucket: "thisWeek",
      dueEvidence: "금요일까지 회신 부탁",
      dueSource: "ask",
      dueDays: 2,
    });
  });

  it("an open commitment in the thread when the mail has no ask due", () => {
    const block = wire(
      { ...UNDECIDED_V3_ROW, tier: "PUSH" },
      {
        inputs: {
          ask: null,
          commitment: { at: new Date("2026-12-14T09:00:00Z"), evidence: "I'll send it Monday" },
        },
        timeZone: SEOUL,
      },
    );
    expect(block).toMatchObject({
      due: "2026-12-14T09:00:00.000Z",
      dueBucket: "overdue",
      dueSource: "commitment",
      dueDays: -2,
    });
  });

  it("INFO mail takes no fallback deadline; no deadline at all is all nulls", () => {
    const inputs = {
      ask: { at: new Date("2026-12-17T00:00:00Z"), evidence: "sale ends" },
      commitment: null,
    };
    for (const row of [
      { ...UNDECIDED_V3_ROW, tier: "INFO" },
      { ...UNDECIDED_V3_ROW, tier: "QUEUE" },
    ]) {
      const block = wire(row, {
        inputs: row.tier === "INFO" ? inputs : NO_DUE_INPUTS,
        timeZone: SEOUL,
      });
      expect(block).toMatchObject({
        due: null,
        dueBucket: null,
        dueEvidence: null,
        dueSource: null,
        dueDays: null,
      });
    }
  });

  it("a manual override hides the reasons, so a decided due has no quote — but keeps its date", () => {
    const block = wire(decided({ isManualOverride: true }), {
      inputs: NO_DUE_INPUTS,
      timeZone: SEOUL,
    });
    expect(block).toMatchObject({
      dueSource: "decision",
      dueEvidence: null,
      dueBucket: "within24h",
    });
  });

  it("buckets in the user's zone", () => {
    // 2026-12-17T03:00Z: tomorrow noon in Seoul, still today (22:00) in New York.
    const block = wire(decided(), { inputs: NO_DUE_INPUTS, timeZone: "America/New_York" });
    expect(block).toMatchObject({ dueBucket: "today", dueDays: 0 });
  });
});
