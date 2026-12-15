import { describe, expect, it, vi } from "vitest";

const planHasFeature = vi.hoisted(() => vi.fn());
vi.mock("../billing/stripe.js", () => ({ planHasFeature }));

import { resolveAgentEligibility } from "../agentcore/agent-eligibility.js";

function allow(features: string[]) {
  planHasFeature.mockImplementation((_plan: string, feature: string) => features.includes(feature));
}

describe("resolveAgentEligibility", () => {
  it("refuses an agent that is switched off", () => {
    allow(["autonomous_agent", "agent_mode_auto"]);
    const r = resolveAgentEligibility({
      autonomousAgent: false,
      agentMode: "SUGGEST",
      plan: "PRO",
      optIn: "explicit",
    });
    expect(r).toEqual({ ok: false, reason: "AGENT_OFF" });
  });

  it("explicit opt-in treats a missing flag as off", () => {
    allow(["autonomous_agent"]);
    const r = resolveAgentEligibility({ agentMode: "SUGGEST", plan: "PRO", optIn: "explicit" });
    expect(r).toEqual({ ok: false, reason: "AGENT_OFF" });
  });

  it("unless-off lets a missing flag through but not an explicit false", () => {
    allow(["autonomous_agent"]);
    expect(resolveAgentEligibility({ plan: "PRO", optIn: "unless-off" })).toEqual({
      ok: true,
      mode: "SUGGEST",
    });
    expect(
      resolveAgentEligibility({ autonomousAgent: false, plan: "PRO", optIn: "unless-off" }),
    ).toEqual({ ok: false, reason: "AGENT_OFF" });
  });

  it("refuses a plan without the autonomous_agent feature", () => {
    allow([]);
    const r = resolveAgentEligibility({
      autonomousAgent: true,
      agentMode: "SUGGEST",
      plan: "FREE",
      optIn: "explicit",
    });
    expect(r).toEqual({ ok: false, reason: "PLAN_LACKS_AGENT" });
  });

  it("passes the role so the ADMIN bypass applies", () => {
    allow([]);
    resolveAgentEligibility({
      autonomousAgent: true,
      plan: "FREE",
      role: "ADMIN",
      optIn: "explicit",
    });
    expect(planHasFeature).toHaveBeenCalledWith("FREE", "autonomous_agent", "ADMIN");
  });

  it("downgrades AUTO to SUGGEST when the plan lacks agent_mode_auto", () => {
    allow(["autonomous_agent"]);
    const r = resolveAgentEligibility({
      autonomousAgent: true,
      agentMode: "AUTO",
      plan: "PRO",
      optIn: "explicit",
    });
    expect(r).toEqual({ ok: true, mode: "SUGGEST" });
  });

  it("keeps AUTO when the plan has agent_mode_auto, and keeps SHADOW", () => {
    allow(["autonomous_agent", "agent_mode_auto"]);
    const base = { autonomousAgent: true, plan: "TEAM", optIn: "explicit" } as const;
    expect(resolveAgentEligibility({ ...base, agentMode: "AUTO" })).toEqual({
      ok: true,
      mode: "AUTO",
    });
    expect(resolveAgentEligibility({ ...base, agentMode: "SHADOW" })).toEqual({
      ok: true,
      mode: "SHADOW",
    });
  });
});
