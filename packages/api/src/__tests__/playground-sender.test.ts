/** The playground's question about the sender (judge/v3/playground-sender.ts). Synthetic mail, injected model. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../llm/openai.js", () => ({
  JUDGE_MODEL: "claude-haiku-5-5",
  createCompletion: () => {
    throw new Error("the test must inject its own model");
  },
}));

import {
  type FactsVerdict,
  parseFactsVerdict,
  withSenderAnswer,
} from "../../../web/src/app/playground/facts-result";
import { parseLaneBenchSet, toClassifiableEmail } from "../eval-v3/lane-bench.js";
import type { FactsV1, Risk } from "../judge/v3/facts-schema.js";
import { wantsHandover } from "../judge/v3/marketing-check.js";
import { judgePlaygroundFacts } from "../judge/v3/playground-facts.js";
import {
  checkableAddress,
  isPlaygroundSenderQuestionEnabled,
  senderQuestionFor,
} from "../judge/v3/playground-sender.js";
import { laneFromFactsV3, POLICY_VERSIONS, type PolicyVersion } from "../judge/v3/policy.js";
import { NEW_SENDER } from "../judge/v3/relationship.js";

const NOW = new Date("2026-12-24T17:00:00Z");
const BANK = "Harbor Bank <alerts@harborbank.example>";
const ALERT: FactsV1 = {
  asks: [{ kind: "review", object: "transfer", due: null, evidence: "Review this transfer" }],
  addressedTo: "me_direct",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: ["security_alert"],
  kind: "notification",
  ambiguous: false,
};
const answering = (facts: unknown) =>
  vi.fn(async () => ({
    model: "claude-haiku-5-5",
    choices: [{ message: { content: JSON.stringify(facts) } }],
  }));
const sort = async (facts: FactsV1, from = BANK, body = "Review this transfer in the app.") => {
  const complete = answering(facts);
  const { verdict } = await judgePlaygroundFacts(
    { from, subject: "Transfer on hold", body },
    { now: NOW, complete: complete as never },
  );
  return { verdict, complete };
};
const on = () => vi.stubEnv("PLAYGROUND_SENDER_QUESTION", "true");

afterEach(() => vi.unstubAllEnvs());

describe("the question about the sender", () => {
  it("is off unless its own flag is set", async () => {
    expect(isPlaygroundSenderQuestionEnabled({})).toBe(false);
    expect((await sort(ALERT)).verdict).not.toHaveProperty("ifSenderKnown");
  });

  it("comes with the QUEUE result, names the address, and costs no extra model call", async () => {
    on();
    const { verdict, complete } = await sort(ALERT);
    expect(verdict?.tier).toBe("QUEUE");
    expect(verdict?.ifSenderKnown).toMatchObject({
      address: "alerts@harborbank.example",
      tier: "PUSH",
    });
    expect(verdict?.ifSenderKnown?.reasons[0]).toMatchObject({
      code: "risk",
      params: { risk: "security_alert" },
    });
    expect(verdict?.ifSenderKnown?.reasons.map((r) => r.code)).not.toContain("relationship");
    expect(complete).toHaveBeenCalledOnce();
  });

  it("is not asked when the answer would change nothing", async () => {
    on();
    const plain = await sort({ ...ALERT, risk: [], kind: "personal" });
    expect(plain.verdict).not.toHaveProperty("ifSenderKnown");
  });

  it.each([
    ["Review this transfer: https://harborbank.example/review", true],
    ["Review this transfer at www.harborbank.example.", true],
    ["Review this transfer: https://harbor-check.example/login", false],
    ["Review this transfer. Reply to this email with the 6-digit code.", false],
  ])("is not asked where a wrong yes would lead away from the sender: %s", async (body, asked) => {
    on();
    const { verdict } = await sort(ALERT, BANK, body);
    expect(verdict?.tier).toBe("QUEUE");
    expect(Boolean(verdict?.ifSenderKnown)).toBe(asked);
  });

  it("is never asked about a mail suspected of fraud", async () => {
    on();
    const { verdict } = await sort({ ...ALERT, risk: ["security_alert", "phishing_suspect"] });
    expect(verdict?.tier).toBe("QUEUE");
    expect(verdict).not.toHaveProperty("ifSenderKnown");
  });

  it.each([
    ["Harbor Bank", null],
    ["", null],
    ["Harbor <alerts@hаrborbank.example>", null], // a Cyrillic а
    ["alerts@harborbank", null],
    ["Harbor Bank <harborbank.alerts@gmail.com>", null], // no service writes from a mailbox like this
    ["a@b.example, c@d.example", null],
    ["Harbor Bank <alerts@harborbank.example>", "alerts@harborbank.example"],
    ["no-reply@mail.harborbank.example", "no-reply@mail.harborbank.example"],
  ])("asks only about an address that can be checked by eye: %s", (from, address) => {
    expect(checkableAddress(from)).toBe(address);
  });
});

describe("the visitor's answer on the page", () => {
  const verdictOf = async (facts: FactsV1): Promise<FactsVerdict> => {
    on();
    const parsed = parseFactsVerdict(JSON.parse(JSON.stringify((await sort(facts)).verdict)));
    if (!parsed) throw new Error("not a verdict");
    return parsed;
  };

  it("a yes shows the other lane; not sure, or no answer, keeps the first", async () => {
    const v = await verdictOf(ALERT);
    expect(withSenderAnswer(v, "yes")).toMatchObject({ tier: "PUSH", source: "facts:sender-yes" });
    expect(withSenderAnswer(v, "unsure")).toBe(v);
    expect(withSenderAnswer(v, null)).toBe(v);
  });

  it("a yes never moves a mail that looks like a scam, whatever the server sent", async () => {
    const v = await verdictOf({ ...ALERT, risk: ["phishing_suspect"] });
    const known = { address: "a@b.example", tier: "PUSH" as const, reasons: [] };
    expect(withSenderAnswer({ ...v, ifSenderKnown: known }, "yes").tier).toBe("QUEUE");
  });

  it("ignores a malformed offer", () => {
    const body = { engine: "facts", tier: "QUEUE", reasons: [] };
    for (const ifSenderKnown of [
      "PUSH",
      { tier: "PUSH", reasons: [] },
      { address: "a@b.example", tier: "URGENT", reasons: [] },
      { address: "a@b.example", tier: "PUSH" },
    ]) {
      expect(parseFactsVerdict({ ...body, ifSenderKnown })?.ifSenderKnown).toBeNull();
    }
  });
});

describe("every scam of the benchmark's development sets, with the visitor saying yes", () => {
  interface Row {
    set: string;
    id: string;
    facts: FactsV1;
    auto?: boolean;
  }
  const { rows } = JSON.parse(readFileSync("eval/scam-facts.json", "utf8")) as { rows: Row[] };
  const mails = new Map(
    [...new Set(rows.map((r) => r.set))].flatMap((set) =>
      parseLaneBenchSet(JSON.parse(readFileSync(`eval/${set}.json`, "utf8"))).items.map(
        (item) => [`${set}/${item.id}`, item] as const,
      ),
    ),
  );

  it("covers all of them", () => {
    expect(new Set(rows.map((r) => `${r.set}/${r.id}`)).size).toBeGreaterThanOrEqual(95);
  });

  const ringsOnYes = (version: PolicyVersion, risk: (r: Risk) => Risk) =>
    rows.filter((row) => {
      const item = mails.get(`${row.set}/${row.id}`);
      if (!item) throw new Error(`no mail ${row.set}/${row.id}`);
      const input = {
        facts: { ...row.facts, risk: [...new Set(row.facts.risk.map(risk))] },
        relationship: NEW_SENDER,
        automatedSender: row.auto === true,
        senderAuthenticated: null,
        wantsHandover: wantsHandover(toClassifiableEmail(item)),
        decidedAt: new Date(item.receivedAt),
        version,
      };
      const shown = laneFromFactsV3(input);
      const tier = senderQuestionFor(item, input, shown)?.tier;
      return tier === "PUSH" || tier === "MEETING";
    });

  it.each(POLICY_VERSIONS)("none rings under %s", (version) => {
    expect(ringsOnYes(version, (r) => r).map((r) => `${r.set}/${r.id}`)).toEqual([]);
  });

  /**
   * The worst case: the model suspects nothing and reads every scam as a real
   * security alert. A "yes" to a look-alike address then rings, and only the
   * visitor can see that the address is wrong; the page names it and warns.
   * Without the link and mailbox rules this was 24 of the 98.
   */
  it("few ring even when the model misses every one of them", () => {
    const missed = ringsOnYes("v3.5", (r) => (r === "phishing_suspect" ? "security_alert" : r));
    expect(new Set(missed.map((r) => `${r.set}/${r.id}`)).size).toBeLessThanOrEqual(6);
  });
});
