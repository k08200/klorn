/** Policy v3.6: the alert question, and when a fraud suspicion is dropped. Synthetic mail. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { alertStateFrom, buildAlertPrompt, opensAlertQuestion } from "../judge/v3/alert-refine.js";
import { extractFacts, type FactsMailInput } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { linkHostsOf, wantsSecretByReply } from "../judge/v3/mail-links.js";
import { laneFromFactsV3, type PolicyInput, policyRules } from "../judge/v3/policy.js";
import { NEW_SENDER } from "../judge/v3/relationship.js";

const AT = new Date("2026-12-10T05:00:00.000Z");
const base: FactsV1 = {
  asks: [],
  addressedTo: "me_direct",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "notification",
  ambiguous: false,
};
const ask = (due: string | null = null) => ({
  kind: "review" as const,
  object: "it",
  due,
  evidence: "if this wasn't you, change your password",
});
const alertFacts = { ...base, risk: ["security_alert" as const], asks: [ask()] };
const KNOWN = { ...NEW_SENDER, inboundCount: 12, firstSeenAt: "2026-08-01T00:00:00.000Z" };
const known: Partial<PolicyInput> = { relationship: KNOWN, senderAuthenticated: true };
const clean = {
  linkHosts: "own",
  htmlLinkHosts: "own",
  wantsSecretByReply: false,
  asksToCall: false,
} as const;
const decide = (facts: FactsV1, over: Partial<PolicyInput> = {}) =>
  laneFromFactsV3({ facts, relationship: NEW_SENDER, decidedAt: AT, version: "v3.6", ...over });
const lane = (facts: FactsV1, over: Partial<PolicyInput> = {}) => decide(facts, over).lane;

afterEach(() => vi.unstubAllEnvs());

it("v3.6 is v3.5 plus one rule", () => {
  expect(policyRules("v3.6")).toEqual({ ...policyRules("v3.5"), readsAlerts: true });
});

describe("an account notice", () => {
  it("reported as normal by a known sender is a record", () => {
    expect(lane(alertFacts, known)).toBe("PUSH");
    expect(lane(alertFacts, { ...known, alert: "reported" })).toBe("INFO");
    expect(lane(alertFacts, { ...known, alert: "reported", version: "v3.5" })).toBe("PUSH");
  });

  it("keeps its lane from a stranger, a failed check, a suspicion or a real deadline", () => {
    expect(lane(alertFacts, { alert: "reported" })).toBe("QUEUE");
    const failed = { ...known, senderAuthenticated: false, alert: "reported" as const };
    expect(lane(alertFacts, failed)).toBe("QUEUE");
    const suspect = { ...alertFacts, risk: ["security_alert", "phishing_suspect"] as const };
    expect(lane({ ...suspect, risk: [...suspect.risk] }, { ...known, alert: "reported" })).toBe(
      "QUEUE",
    );
    const due = { ...alertFacts, asks: [ask("2026-12-10T09:00:00.000Z")] };
    expect(lane(due, { ...known, alert: "reported" })).toBe("PUSH");
  });

  it("to be done later waits in QUEUE; held rings, for a known sender only", () => {
    expect(lane(alertFacts, { ...known, alert: "later" })).toBe("QUEUE");
    const held = { ...base, asks: [ask()] };
    expect(lane(held, known)).toBe("QUEUE");
    expect(lane(held, { ...known, alert: "held" })).toBe("PUSH");
    expect(lane(held, { alert: "held" })).toBe("QUEUE");
  });
});

describe("an account notice that fails the sender check", () => {
  const quiet = { ...base, risk: ["account_change" as const] };
  const forged = { senderAuthenticated: false, wantsHandover: true };

  it("stays visible when its text wants a login, without the phishing warning", () => {
    expect(lane(quiet, forged)).toBe("QUEUE");
    expect(JSON.stringify(decide(quiet, forged).reasons)).not.toContain("phishing");
    expect(lane(quiet, { ...forged, version: "v3.5" })).toBe("INFO");
  });

  it("is a record when it wants nothing, passes the check, or is no account notice", () => {
    expect(lane(quiet, { ...forged, wantsHandover: false })).toBe("INFO");
    expect(lane(quiet, { ...forged, senderAuthenticated: null })).toBe("INFO");
    expect(lane(base, forged)).toBe("INFO");
  });
});

describe("the fraud suspicion", () => {
  const suspect: FactsV1 = { ...base, risk: ["phishing_suspect"], asks: [ask()] };
  const held = { ...known, ...clean, alert: "held" as const };

  it("is dropped for a known, authenticated service whose mail leads nowhere else", () => {
    expect(lane(suspect, held)).toBe("PUSH");
    expect(JSON.stringify(decide(suspect, held).reasons)).not.toContain("phishing");
    expect(lane(suspect, { ...held, linkHosts: "none" })).toBe("PUSH");
  });

  it.each([
    ["a stranger", { relationship: NEW_SENDER }],
    ["no relationship", { relationship: null }],
    ["a failed check", { senderAuthenticated: false }],
    ["no verdict", { senderAuthenticated: null }],
    ["a foreign link", { linkHosts: "foreign" as const }],
    ["links unknown", { linkHosts: undefined }],
    ["a secret by reply", { wantsSecretByReply: true }],
    ["a reply not checked", { wantsSecretByReply: undefined }],
    ["v3.5", { version: "v3.5" as const }],
  ])("stays with %s", (_name, over) => {
    const d = decide(suspect, { ...held, ...over });
    expect(d.lane).toBe("QUEUE");
    expect(JSON.stringify(d.reasons)).toContain("phishing_suspect");
  });

  it("stays on a person's mail: a hijacked colleague is known and authenticated too", () => {
    expect(lane({ ...suspect, kind: "work_thread" }, held)).toBe("QUEUE");
  });
});

describe("where a mail leads", () => {
  it.each([
    ["Open https://www.paypal.example/disputes，then confirm", "own"],
    ["请登录 https://pay.paypal.example，确认", "own"],
    ["Go to paypal.example and log in. Sent to me@studio.example", "own"],
    ["Open the app and choose Activity.", "none"],
    ["Open https://paypal.example.evil.example/x", "foreign"],
    ["Open https://paypal.example or https://paypa1.example", "foreign"],
    ["Open http://192.0.2.7/login", "foreign"],
    ["Open https://paypal.example@evil.example/", "foreign"],
    ["Open https://pаypal.example/", "foreign"],
  ])("%s → %s", (text, hosts) => {
    expect(linkHostsOf("PayPal <service@intl.paypal.example>", text)).toBe(hosts);
  });

  it.each([
    [`Open https://paypal.example${"a".repeat(300)}@evil.example/`, "foreign"],
    ["Open https://paypal.example，请登录并确认。谢谢", "own"],
    ["Open https://paypal.example请登录并确认", "own"],
    // A browser would read 。中国 as the end of the host.
    ["Open https://paypal.example请登录。中国", "foreign"],
    ["Open https://paypal.example/a?next=x@y.example", "own"],
  ])("reads only the host, and distrusts an endless one", (text, hosts) => {
    expect(linkHostsOf("PayPal <service@paypal.example>", text)).toBe(hosts);
  });

  it.each([
    "https://evil。com",
    "https://paypal.example。evil.example/login",
    "https://a_b.evil.example",
    "https://evil%2eexample",
    "http://3232235777/",
    "http://0xC0A80001/",
    "http://[::1]/",
    "https://localhost/",
    "https://paypal.xn--p1ai",
    "https://xn--pypal-4ve.example/",
    "https://a.b.c.d.e.f.g.h.i.j.paypal.example.evil.example/",
    "https://a.b.c.d.e.f.g.h.i.paypal.example/",
    "https://paypal.example\\@evil.example/",
    "https://paypal.example:pw@evil.example/",
    "https://paypal.example\u200b.evil.example/",
    "https://ｅvil.example/",
    "https:///evil.example",
    "https://",
    "ftp://paypal.example/x",
    "www.evil_site.example",
    "www.evil.example",
    "a.b.c.d.e.f.g.h.i.j.evil.example",
    "paypal.xn--p1ai",
  ])("a link that cannot be read cleanly is foreign: %s", (link) => {
    const from = "PayPal <service@paypal.example>";
    expect(linkHostsOf(from, `Open ${link} now`)).toBe("foreign");
    expect(linkHostsOf(from, link)).toBe("foreign");
    expect(linkHostsOf(from, `https://paypal.example and ${link}`)).toBe("foreign");
  });

  it.each([
    ["Open https://www.paypal.example:443/a?b=c#d.", "own"],
    ["(https://paypal.example), <https://pay.paypal.example>", "own"],
    ["Visit www.paypal.example, or paypal.example.", "own"],
    ["IP 203.0.113.7, version 3.5, $1.200, me@studio.example, 12.8.", "none"],
  ])("still reads ordinary text: %s", (text, hosts) => {
    expect(linkHostsOf("PayPal <service@paypal.example>", text)).toBe(hosts);
  });

  // The text of a live mail, on the server's only thread.
  it.each([
    ["letters after a scheme", `https://${"가".repeat(200_000)}`],
    ["schemes", "https://".repeat(25_000)],
    ["schemes with letters", "https://가나".repeat(20_000)],
    ["www", "www.".repeat(50_000)],
    ["dots after a host", `https://a.example${"。".repeat(199_000)}`],
    ["bare names", "a.example ".repeat(20_000)],
    ["latin run", "a".repeat(200_000)],
    ["dotted run", "a.".repeat(100_000)],
    ["dashes", "a-".repeat(100_000)],
    ["reply words", "reply ".repeat(33_000)],
    ["digits", "1".repeat(200_000)],
    ["spaces", `reply${" ".repeat(200_000)}`],
  ])("stays fast on 200,000 characters of %s", (_name, text) => {
    const started = performance.now();
    linkHostsOf("PayPal <service@paypal.example>", text);
    wantsSecretByReply(text);
    // Tens of milliseconds here; a quadratic scan takes many seconds.
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("sees a secret asked for by reply, not a warning about one", () => {
    expect(wantsSecretByReply("Reply to this mail with the 6-digit code.")).toBe(true);
    expect(wantsSecretByReply("카드 번호를 이 메일로 회신해 주세요")).toBe(true);
    expect(wantsSecretByReply("请把验证码回复给我们")).toBe(true);
    expect(wantsSecretByReply("Open the app and change your password.")).toBe(false);
  });
});

describe("the questions", () => {
  const ok = { senderAuthenticated: true, spam: false };
  const mail = { from: "a", subject: "Proposal", body: "We offer a free trial of our platform." };

  it("alert: a machine's mail to the user with a risk", () => {
    expect(opensAlertQuestion(alertFacts, ok)).toBe(true);
    expect(opensAlertQuestion({ ...alertFacts, risk: ["phishing_suspect"] }, ok)).toBe(true);
    expect(opensAlertQuestion({ ...alertFacts, risk: [] }, ok)).toBe(false);
    expect(opensAlertQuestion({ ...alertFacts, kind: "personal" }, ok)).toBe(false);
    expect(opensAlertQuestion({ ...alertFacts, addressedTo: "bulk" }, ok)).toBe(false);
    expect(opensAlertQuestion(alertFacts, { ...ok, spam: true })).toBe(false);
    expect(opensAlertQuestion(alertFacts, { ...ok, senderAuthenticated: false })).toBe(false);
  });

  it("believes only a sure answer it knows, and wraps the mail as untrusted", () => {
    expect(alertStateFrom({ kind: "held", sure: 0.9 })).toBe("held");
    for (const a of [{}, { kind: "held" }, { kind: "held", sure: 0.6 }, { kind: "x", sure: 1 }]) {
      expect(alertStateFrom(a)).toBeNull();
    }
    expect(buildAlertPrompt(mail)).toContain('<untrusted_content source="email:body">');
  });
});

describe("extractFacts", () => {
  const input: FactsMailInput = {
    from: "Bank <alerts@bank.example>",
    to: "me@acme.example",
    cc: null,
    userAddresses: ["me@acme.example"],
    subject: "New sign-in",
    snippet: "",
    body: "New sign-in. If this wasn't you, change your password.",
    labels: [],
    hasListUnsubscribe: false,
    listId: null,
    precedence: null,
    autoSubmitted: null,
    hasCalendarInvite: false,
    userRepliedAfter: false,
    dateHeader: null,
    receivedAt: AT,
    userTimeZone: "Asia/Seoul",
  };
  const answer = (content: unknown) =>
    ({
      model: "claude-haiku-5-5",
      choices: [{ message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    }) as never;
  const run = (facts: FactsV1, over: Partial<FactsMailInput>, ...then: unknown[]) => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.6");
    const complete = vi.fn().mockResolvedValueOnce(answer(facts));
    for (const t of then) {
      if (t instanceof Error) complete.mockRejectedValueOnce(t);
      else complete.mockResolvedValueOnce(answer(t));
    }
    return extractFacts({ ...input, ...over }, { complete }).then((r) => ({ r, complete }));
  };
  const risky = { ...base, risk: ["security_alert" as const] };

  it("keeps the alert answer beside the facts, which stay as read", async () => {
    const { r, complete } = await run(risky, {}, { kind: "reported", sure: 0.9 });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(r.signals.alert).toBe("reported");
    expect(r.facts?.risk).toEqual(["security_alert"]);
    expect(r.usage?.promptTokens).toBe(2000);
  });

  it("a failed alert question changes nothing", async () => {
    const { r } = await run(risky, {}, new Error("down"));
    expect(r.signals).not.toHaveProperty("alert");
    expect(r.facts?.risk).toEqual(["security_alert"]);
  });

  it("does not ask under v3.5", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.5");
    const complete = vi.fn().mockResolvedValue(answer(risky));
    const r = await extractFacts(input, { complete });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(r.signals).not.toHaveProperty("alert");
  });
});
