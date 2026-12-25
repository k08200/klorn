/** The facts result card's rules, checked against the engine's own codes. */
import { describe, expect, it } from "vitest";
import {
  classifyErrorFor,
  classifyRequestBody,
  MAX_CALLS_PER_SORT,
} from "../../../web/src/app/playground/classify-wire";
import {
  looksLikeScam,
  parseFactsVerdict,
  reasonLines,
} from "../../../web/src/app/playground/facts-result";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { MAIL_KINDS } from "../judge/v3/facts-schema.js";
import { playgroundFactsMaxCalls } from "../judge/v3/playground-facts.js";
import { REASON_CODES } from "../judge/v3/reasons.js";

const reason = (code: string, params: Record<string, unknown> = {}, evidence?: string) => ({
  code,
  params,
  evidence: evidence ?? null,
  evidenceIn: evidence ? "body" : null,
});
const body = (...reasons: unknown[]) => ({
  engine: "facts",
  tier: "QUEUE",
  reasons,
  source: "facts",
  model: "claude-haiku-5-5",
  timeZone: "Asia/Seoul",
  timeZoneFallback: false,
});
const verdict = (...reasons: unknown[]) => {
  const v = parseFactsVerdict(body(...reasons));
  if (!v) throw new Error("not a verdict");
  return v;
};

const DUE = "2026-12-24T08:00:00Z";
const CASES = [
  ...REASON_CODES.map((code) => reason(code)),
  ...MAIL_KINDS.map((kind) => reason("kind", { kind })),
  ...["phishing_suspect", "payment_failed", "security_alert"].map((risk) =>
    reason("risk", { risk }),
  ),
  reason("ask", { due: DUE }),
  reason("ask_due_soon", { due: DUE }),
];

describe("facts result card", () => {
  it.each(CASES)("has a sentence in every language for $code $params", (r) => {
    const [line] = reasonLines(verdict(r), "en");
    expect(line).toBeDefined();
    for (const locale of [en, ko, zh] as Array<Record<string, string>>) {
      expect(locale[line.key], line.key).toBeTruthy();
    }
  });

  it("shows the deadline in the zone the server used", () => {
    const [line] = reasonLines(verdict(reason("ask_due_soon", { due: DUE })), "en");
    expect(line.vars?.due).toMatch(/Dec 24, 2026.*5:00\sPM/);
  });

  it("shows a bare day without an hour, and neither when the API claims none", () => {
    // West of UTC too: the day is a date, not an instant to convert.
    const west = { ...verdict(reason("ask", { dueDay: "2026-12-24" })), timeZone: "America/Lima" };
    expect(reasonLines(west, "en")[0]).toMatchObject({
      key: "playground.reason.ask.due",
      vars: { due: "Dec 24, 2026" },
    });
    const today = verdict(reason("ask_due_soon", { dueDay: "2026-12-24", dueToday: true }));
    expect(reasonLines(today, "en")[0].key).toBe("playground.reason.ask_due_soon.today");
    for (const params of [{}, { dueDay: "soon" }, { dueDay: "2026-99-99" }]) {
      const [line] = reasonLines(verdict(reason("ask_due_soon", params)), "en");
      expect(line).toMatchObject({ key: "playground.reason.ask_due_soon" });
      expect(line.vars).toBeUndefined();
    }
  });

  it("puts a scam warning first even when an ask chose the lane", () => {
    const v = verdict(
      reason("ask", {}, "wire the money"),
      reason("risk", { risk: "phishing_suspect" }),
    );
    expect(looksLikeScam(v)).toBe(true);
    expect(reasonLines(v, "en").map((l) => l.key)).toEqual([
      "playground.reason.risk.phishing_suspect",
      "playground.reason.ask",
    ]);
  });

  it("leaves out a code it does not know", () => {
    expect(reasonLines(verdict(reason("from_the_future"), reason("bulk")), "en")).toHaveLength(1);
  });

  it("does not take the score result, or a broken body, for a facts verdict", () => {
    expect(parseFactsVerdict({ tier: "PUSH", features: {}, reason: "x" })).toBeNull();
    expect(parseFactsVerdict({ ...body(), tier: "URGENT" })).toBeNull();
    expect(parseFactsVerdict(null)).toBeNull();
  });

  it("says as many calls before the click as the server can make", () => {
    expect(MAX_CALLS_PER_SORT).toBe(playgroundFactsMaxCalls(true));
  });

  it("says plainly that a model gave no readable answer, or none in time", () => {
    const unreadable = { error: "model_unreadable", model: "gpt-6-luna" };
    expect(classifyErrorFor(502, unreadable, "byok")).toEqual({
      key: "playground.error.modelUnreadable",
      model: "gpt-6-luna",
    });
    expect(classifyErrorFor(504, { error: "model_timeout" }, "byok").key).toBe(
      "playground.error.modelTimeout",
    );
    const badKey = { error: "model_failed", detail: "401 invalid x-api-key" };
    expect(classifyErrorFor(502, badKey, "byok")).toEqual({
      key: "playground.error.failed",
      detail: "401 invalid x-api-key",
    });
  });

  it("sends the zone on both paths, so the same mail gets the same deadline", () => {
    const draft = { from: "a@example.com", subject: "s", body: "b" };
    expect(classifyRequestBody({ mode: "demo", ...draft }, "Asia/Seoul").timeZone).toBe(
      "Asia/Seoul",
    );
    expect(classifyRequestBody({ mode: "demo", ...draft })).not.toHaveProperty("timeZone");
    const byok = { mode: "byok" as const, provider: "anthropic" as const, apiKey: "k", model: "m" };
    expect(classifyRequestBody({ ...byok, ...draft }, "Asia/Seoul").timeZone).toBe("Asia/Seoul");
  });
});
