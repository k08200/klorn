/**
 * sender-policy invariants. The short-circuit allowlists encode a safety
 * property: a sender prior may skip the LLM, but it must NEVER be able to skip
 * straight to SILENT — a stale/wrong prior that mutes a sender is a silent
 * one-way door (the user never sees the suppressed mail, so never overrides it
 * to correct the prior). These tests pin that invariant so a future edit to the
 * allowlists can't quietly reopen the door.
 */

import { describe, expect, it } from "vitest";
import {
  engagementKindOf,
  PRIOR_SHORTCIRCUIT_TIERS,
  SENDER_PRIOR_POLICY,
  type SenderFacts,
} from "../learning/sender-policy.js";

const baseFacts: SenderFacts = {
  tierHistory: {},
  manualOverrides: 0,
  interaction: null,
  commitments: null,
  engagement: null,
};

describe("engagementKindOf", () => {
  it("returns null when there's no engagement fact (or no facts at all)", () => {
    expect(engagementKindOf(null)).toBeNull();
    expect(engagementKindOf(undefined)).toBeNull();
    expect(engagementKindOf(baseFacts)).toBeNull();
  });

  it("classifies measured engagement as DIRECT", () => {
    expect(
      engagementKindOf({
        ...baseFacts,
        engagement: { importance: 0.9, outboundCount: 5, propagated: false },
      }),
    ).toBe("DIRECT");
  });

  it("classifies an inferred org prior as PROPAGATED", () => {
    expect(
      engagementKindOf({
        ...baseFacts,
        engagement: { importance: 0.4, outboundCount: 0, propagated: true },
      }),
    ).toBe("PROPAGATED");
  });
});

describe("PRIOR_SHORTCIRCUIT_TIERS", () => {
  it("has one kind, the user's own corrections: never the model's verdicts (#712)", () => {
    expect(Object.keys(PRIOR_SHORTCIRCUIT_TIERS)).toEqual(["override"]);
  });

  it("never lets a prior short-circuit to SILENT (no silent one-way door)", () => {
    expect(PRIOR_SHORTCIRCUIT_TIERS.override.has("SILENT")).toBe(false);
  });

  it("never lets a prior short-circuit to AUTO (floors are the LLM's job)", () => {
    expect(PRIOR_SHORTCIRCUIT_TIERS.override.has("AUTO")).toBe(false);
  });

  it("lets the user's corrections short-circuit to PUSH or QUEUE, and nothing else", () => {
    expect([...PRIOR_SHORTCIRCUIT_TIERS.override].sort()).toEqual(["PUSH", "QUEUE"]);
  });
});

describe("SENDER_PRIOR_POLICY", () => {
  it("never skips the LLM on a single correction, or on old ones", () => {
    expect(SENDER_PRIOR_POLICY.overrideMin).toBeGreaterThanOrEqual(2);
    expect(SENDER_PRIOR_POLICY.overrideMaxAgeDays).toBeLessThanOrEqual(60);
  });

  it("has no bar for the model's own verdicts: they never build a prior (#712)", () => {
    expect(Object.keys(SENDER_PRIOR_POLICY)).not.toContain("historyMin");
    expect(Object.keys(SENDER_PRIOR_POLICY)).not.toContain("historyMaxAgeDays");
  });

  it("keeps the few-shot cap within the correction pool it samples from", () => {
    expect(SENDER_PRIOR_POLICY.maxFewShot).toBeLessThanOrEqual(
      SENDER_PRIOR_POLICY.correctionPoolSize,
    );
  });
});
