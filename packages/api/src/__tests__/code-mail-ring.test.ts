/**
 * CODE_MAIL_RING_ENABLED: a mail with a live sign-in code rings even when the
 * judge did not call it urgent, once, and no channel ever carries the code.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb, type Row } from "./helpers/fake-db.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown }));
const judgeEmail = vi.hoisted(() => vi.fn());
const sendPushNotification = vi.hoisted(() => vi.fn(async () => ({})));
const pushNotification = vi.hoisted(() => vi.fn());
const mailCautionFor = vi.hoisted(() => vi.fn());
const planV3Write = vi.hoisted(() => vi.fn());

vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => dbHolder.current as FakeDb);
  return { prisma, db: prisma };
});
vi.mock("../mail/mail-caution.js", () => ({ mailCautionFor }));
vi.mock("../judge/v3/live-judge.js", () => ({
  planV3Write,
  judgementUnderPlan: (judgement: object, plan: { tier: string }) => ({
    ...judgement,
    tier: plan.tier,
  }),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail }));
vi.mock("../judge/judge-context.js", () => ({
  buildJudgeContext: vi.fn(async () => ({ corrections: [], senderPrior: null, senderFacts: null })),
}));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../notify/push.js", () => ({ sendPushNotification }));
vi.mock("../websocket.js", () => ({ pushNotification }));
vi.mock("../notify/conversations-updated.js", () => ({ notifyConversationsUpdated: vi.fn() }));
vi.mock("../mail/gmail-labels.js", () => ({
  applyLaneLabel: vi.fn(async () => "applied"),
  isLabelModeEnabled: () => false,
  laneForLabelIds: vi.fn(async () => null),
}));

import { judgeAndMirrorEmail } from "../judge/email-firewall.js";

const USER = "user-1";
const NOW = new Date("2026-11-07T10:00:00.000Z");
const MINUTE = 60_000;
const CODE = "274815";

let db: FakeDb;

interface Mail {
  gmailId?: string;
  subject?: string;
  snippet?: string;
  labels?: string[];
  ageMs?: number;
  dmarcPass?: boolean | null;
  /** Hours since the same address wrote before; null = never. */
  knownForHours?: number | null;
}

async function arrive(tier: string, mail: Mail = {}) {
  const receivedAt = new Date(NOW.getTime() - (mail.ageMs ?? MINUTE));
  const row = {
    id: "email-1",
    gmailId: mail.gmailId ?? "18c2f0a1b2c3d4e5",
    from: "Shop <login@shop.example>",
    subject: mail.subject ?? "Your verification code",
    snippet: mail.snippet ?? `Your verification code is ${CODE}.`,
    labels: mail.labels ?? ["INBOX"],
    receivedAt,
    linkedInboxAccountId: null,
  };
  const hours = mail.knownForHours === undefined ? 48 : mail.knownForHours;
  const before = new Date(receivedAt.getTime() - (hours ?? 0) * 60 * MINUTE);
  const earlier =
    hours === null
      ? []
      : [
          {
            ...row,
            id: "email-0",
            gmailId: "earlier",
            userId: USER,
            to: "me@example.com",
            fromAddress: "login@shop.example",
            subject: "Welcome",
            snippet: "Hello",
            labels: ["INBOX"],
            receivedAt: before,
            createdAt: before,
            dmarcPass: true,
          },
        ];
  db = createFakeDb({
    automationConfig: [],
    emailMessage: [
      {
        ...row,
        userId: USER,
        to: "me@example.com",
        createdAt: receivedAt,
        fromAddress: "login@shop.example",
        dmarcPass: mail.dmarcPass === undefined ? true : mail.dmarcPass,
      },
      ...earlier,
    ],
    attentionItem: [],
    decisionLabel: [],
    linkedInboxAccount: [],
    notification: [],
    user: [],
  });
  dbHolder.current = db;
  judgeEmail.mockResolvedValue({
    tier,
    reason: `Code ${CODE}`,
    features: { confidence: 0.9, senderTrust: 0.8, reversibility: 0.5, urgency: 0.2 },
    source: "llm",
    autoEligible: false,
  });
  await judgeAndMirrorEmail(USER, row);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  vi.stubEnv("CODE_MAIL_RING_ENABLED", "true");
  mailCautionFor.mockResolvedValue(null);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("ringing for a sign-in code", () => {
  it.each([
    "18c2f0a1b2c3d4e5",
    "outlook:AAMk1",
  ])("rings once for a QUEUE code mail (%s), with its expiry and never the code", async (gmailId) => {
    await arrive("QUEUE", { gmailId });
    expect(sendPushNotification).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify([
      sendPushNotification.mock.calls,
      pushNotification.mock.calls,
      db.tables.notification as Row[],
    ]);
    expect(sent).toContain(
      `"codeExpiresAt":"${new Date(NOW.getTime() + 9 * MINUTE).toISOString()}"`,
    );
    expect(sent).not.toContain(CODE);
  });

  it("a PUSH code mail rings once, not twice", async () => {
    await arrive("PUSH");
    expect(sendPushNotification).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string, Mail]>([
    ["the judge silenced it", "SILENT", {}],
    ["the code is over ten minutes old", "QUEUE", { ageMs: 11 * MINUTE }],
    ["it is in spam", "QUEUE", { labels: ["SPAM"] }],
    ["no code can be read", "QUEUE", { snippet: "Open the app to continue." }],
    ["it is an ordinary mail", "QUEUE", { subject: "Lunch", snippet: "Room 274815?" }],
  ])("stays quiet when %s", async (_why, tier, mail) => {
    await arrive(tier, mail);
    expect(sendPushNotification).not.toHaveBeenCalled();
  });

  it.each(["", "false"])("stays quiet while the flag is off (%j)", async (value) => {
    vi.stubEnv("CODE_MAIL_RING_ENABLED", value);
    await arrive("QUEUE");
    expect(sendPushNotification).not.toHaveBeenCalled();
  });

  it("stays quiet for a mail that calls for a second look", async () => {
    mailCautionFor.mockResolvedValue({ reasons: [{ kind: "firstMail" }] });
    await arrive("QUEUE");
    expect(sendPushNotification).not.toHaveBeenCalled();
  });

  it.each([
    null,
    false,
  ])("no reading and no passed sender check (%j): stays quiet", async (dmarcPass) => {
    await arrive("QUEUE", { dmarcPass });
    expect(sendPushNotification).not.toHaveBeenCalled();
  });

  describe("under policy v3", () => {
    const plan = (basis: string, risk: string[] = []) =>
      planV3Write.mockResolvedValue({
        tier: "QUEUE",
        push: { kind: "none" },
        v3: {
          v3PolicyVersion: "v3.7",
          v3Decision: {
            basis,
            reasons: risk.map((r) => ({ code: "risk", params: { risk: r } })),
            threadTurn: null,
          },
          v3Due: null,
          v3Importance: 0,
          heldAt: null,
        },
      });
    beforeEach(() => {
      vi.stubEnv("JUDGE_V3_POLICY", "true");
      vi.stubEnv("JUDGE_V3_SHADOW", "true");
    });

    it.each<[string, number, string, string[], boolean | null]>([
      ["read, nothing suspicious, no sender verdict", 1, "llm", [], null],
      ["read, a real security notice", 1, "llm", ["security_alert"], true],
      ["read as phishing, though the sender check passed", 0, "llm", ["phishing_suspect"], true],
      ["read, but the sender check failed", 0, "llm", [], false],
      ["not read, no sender verdict", 0, "keyword", [], null],
      ["not read, the sender check passed", 1, "keyword", [], true],
    ])("%s: rings %i times", async (_why, rings, basis, risk, dmarcPass) => {
      plan(basis, risk);
      await arrive("QUEUE", { dmarcPass });
      expect(planV3Write).toHaveBeenCalledTimes(1);
      expect(sendPushNotification).toHaveBeenCalledTimes(rings);
    });

    it.each<[string, number, string, boolean | null, number | null]>([
      ["both hold: a first mail rings", 1, "llm", true, null],
      ["read, no sender verdict, a first mail", 0, "llm", null, null],
      ["read, no sender verdict, first mail an hour ago", 0, "llm", null, 1],
      ["not read, check passed, a first mail", 0, "keyword", true, null],
      ["not read, no verdict, a known sender", 0, "keyword", null, 48],
    ])("%s: rings %i times", async (_why, rings, basis, dmarcPass, knownForHours) => {
      plan(basis);
      await arrive("QUEUE", { dmarcPass, knownForHours });
      expect(sendPushNotification).toHaveBeenCalledTimes(rings);
    });

    it("the plan failed: only a passed sender check rings", async () => {
      planV3Write.mockRejectedValue(new Error("down"));
      await arrive("QUEUE", { dmarcPass: null });
      expect(sendPushNotification).not.toHaveBeenCalled();
      await arrive("QUEUE", { dmarcPass: true });
      expect(sendPushNotification).toHaveBeenCalledTimes(1);
    });
  });
});
