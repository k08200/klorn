import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../llm/openai.js", () => ({
  JUDGE_MODEL: "claude-haiku-5-5",
  createCompletion: () => {
    throw new Error("the test must inject its own model");
  },
}));

import { isPlaygroundFactsEnabled, judgePlaygroundFacts } from "../judge/v3/playground-facts.js";
import { POLICY_VERSION } from "../judge/v3/policy.js";

const NOW = new Date("2026-12-24T17:00:00Z");
const MAIL = {
  from: "Dana Lee <dana@example.com>",
  subject: "Contract for today",
  body: "Can you sign the contract by 5pm today? Thanks, Dana",
  timeZone: "America/Los_Angeles",
};
const FACTS = {
  asks: [
    {
      kind: "decide",
      object: "sign the contract",
      due: "2026-12-24T17:00:00-08:00",
      evidence: "sign the contract by 5pm today",
    },
  ],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [] as string[],
  kind: "work_thread",
  ambiguous: false,
};

const answering = (content: string) =>
  vi.fn(async (_params: { messages: Array<{ content?: unknown }> }) => ({
    model: "claude-haiku-5-5",
    choices: [{ message: { content } }],
  }));
const run = (complete: ReturnType<typeof answering>, mail: Partial<typeof MAIL> = {}) =>
  judgePlaygroundFacts({ ...MAIL, ...mail }, { now: NOW, complete: complete as never });
const promptOf = (complete: ReturnType<typeof answering>) =>
  JSON.stringify(complete.mock.calls[0]?.[0].messages);

afterEach(() => vi.unstubAllEnvs());

describe("the playground on facts and policy v3", () => {
  it("is off unless the flag is set", () => {
    expect(isPlaygroundFactsEnabled({})).toBe(false);
    expect(isPlaygroundFactsEnabled({ PLAYGROUND_FACTS_ENABLED: "false" })).toBe(false);
    expect(isPlaygroundFactsEnabled({ PLAYGROUND_FACTS_ENABLED: "true" })).toBe(true);
  });

  it("returns the lane, the deciding reason with its quote, and no made-up relationship", async () => {
    const verdict = await run(answering(JSON.stringify(FACTS)));
    expect(verdict).toMatchObject({
      engine: "facts",
      tier: "PUSH",
      source: "facts",
      model: "claude-haiku-5-5",
      policyVersion: POLICY_VERSION,
      timeZone: "America/Los_Angeles",
      timeZoneFallback: false,
    });
    expect(verdict?.reasons[0]).toMatchObject({
      code: "ask_due_soon",
      evidence: "sign the contract by 5pm today",
      evidenceIn: "body",
    });
    expect(verdict?.reasons.map((r) => r.code)).not.toContain("relationship");
  });

  it("never interrupts for a suspected scam", async () => {
    const verdict = await run(answering(JSON.stringify({ ...FACTS, risk: ["phishing_suspect"] })));
    expect(verdict?.tier).toBe("QUEUE");
    expect(verdict?.reasons.some((r) => r.params.risk === "phishing_suspect")).toBe(true);
  });

  it("reads the policy version from the live judge's setting", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.0");
    expect((await run(answering(JSON.stringify(FACTS))))?.policyVersion).toBe("v3.0");
  });

  it("gives the model the visitor's zone", async () => {
    const complete = answering(JSON.stringify(FACTS));
    await run(complete);
    expect(promptOf(complete)).toContain("America/Los_Angeles");
  });

  it.each([
    undefined,
    "",
    "Mars/Base",
    "+09:00",
    "UTC\nzone injection",
  ])("falls back to UTC for the zone %j and says so", async (timeZone) => {
    const complete = answering(JSON.stringify(FACTS));
    const verdict = await judgePlaygroundFacts(
      { ...MAIL, timeZone },
      { now: NOW, complete: complete as never },
    );
    expect(verdict).toMatchObject({ timeZone: "UTC", timeZoneFallback: true });
    expect(promptOf(complete)).not.toContain("zone injection");
  });

  it("gives no verdict when the model never answers usably, after at most four calls", async () => {
    const malformed = answering("not json");
    expect(await run(malformed)).toBeNull();
    expect(malformed).toHaveBeenCalledTimes(2);
    const down = vi.fn(async () => {
      throw new Error("down");
    });
    expect(await run(down as never)).toBeNull();
    expect(down.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("files clear marketing without a model and names none", async () => {
    const complete = answering("{}");
    const verdict = await run(complete, { subject: "(광고) 주말 할인" });
    expect(verdict).toMatchObject({ tier: "SILENT", source: "fast-path", model: null });
    expect(complete).not.toHaveBeenCalled();
  });
});
