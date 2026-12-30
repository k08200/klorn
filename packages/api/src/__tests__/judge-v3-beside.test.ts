/** LANE_BESIDE_V2: v3's lane beside v2's, counted and never acted on. Synthetic mail. */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  label: vi.fn(),
  labels: vi.fn(),
  facts: vi.fn(),
  mails: vi.fn(),
  user: "owner",
}));
vi.mock("../db.js", () => {
  const client = {
    decisionLabel: { findFirst: m.label, findMany: m.labels },
    attentionFacts: { findMany: m.facts },
    emailMessage: { findMany: m.mails },
  };
  return { db: client, prisma: client };
});
vi.mock("../auth.js", () => ({ requireAuth: async () => {}, getUserId: () => m.user }));

import {
  type BesideMark,
  loadBesideList,
  logBesideDay,
  readBesideMark,
  resetBesideLogForTests,
  summarizeBeside,
  withBesideMark,
} from "../judge/v3/beside.js";
import { besideOpenTo, maybeLogBesideDay } from "../judge/v3/beside-flag.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import type { ShadowMail } from "../judge/v3/shadow.js";
import { laneBesideRoutes } from "../routes/lane-beside.js";

const NOW = new Date("2026-12-26T03:00:00Z");
const SECRET = "the-words-of-the-mail";

beforeEach(() => {
  vi.stubEnv("LANE_BESIDE_V2", "cohort");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone,owner");
  vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.7");
  m.user = "owner";
  m.label.mockResolvedValue({ shownTier: "QUEUE", decidedBy: "llm" });
  m.labels.mockResolvedValue([]);
  resetBesideLogForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const facts: FactsV1 = {
  asks: [{ kind: "provide", object: "x", due: "2026-12-26T08:00:00Z", evidence: SECRET }],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [],
  kind: "work_thread",
  ambiguous: false,
};
const mail = {
  emailId: "e1",
  from: "Dana <dana@example.com>",
  subject: SECRET,
  snippet: SECRET,
  body: SECRET,
  labels: [],
  receivedAt: NOW,
  hasListUnsubscribe: false,
  senderAuthenticated: true,
} as unknown as ShadowMail;
const extraction = (f: FactsV1 | null = facts) =>
  ({ facts: f, signals: { automatedSender: false, spam: false } }) as never;
const mark = async (over: object = {}) => {
  const input = {
    userId: "owner",
    mail,
    v2Tier: "QUEUE",
    relationship: null,
    ms: 1234.6,
    now: NOW,
  };
  const out = await withBesideMark({ ...input, extraction: extraction(), ...over });
  return (out.signals as { beside?: BesideMark }).beside;
};

describe("who is compared", () => {
  it("only the cohort, whatever turns the switch on, and nobody while it is off", () => {
    for (const mode of ["cohort", "true"]) {
      vi.stubEnv("LANE_BESIDE_V2", mode);
      expect([besideOpenTo("owner"), besideOpenTo("stranger")]).toEqual([true, false]);
    }
    vi.stubEnv("LANE_BESIDE_V2", "");
    expect(besideOpenTo("owner")).toBe(false);
  });
});

describe("the mark", () => {
  it("is v3's lane as the live path decides it: one word, no mail text", async () => {
    const got = await mark();
    expect(got).toEqual({ v2: "QUEUE", v3: "PUSH", differs: true, version: "v3.7", ms: 1235 });
    expect(JSON.stringify(got)).not.toContain(SECRET);
  });

  it("keeps v2's own lane for mail its shortcuts decide", async () => {
    m.label.mockResolvedValue({ shownTier: "SILENT", decidedBy: "sender-prior" });
    expect(await mark()).toMatchObject({ v2: "SILENT", v3: "SILENT", differs: false });
  });

  it("uses the lane v2 gave, not one the user moved the mail to since", async () => {
    m.label.mockResolvedValue({ shownTier: "INFO", decidedBy: "llm" });
    expect(await mark({ v2Tier: "PUSH" })).toMatchObject({ v2: "INFO" });
    m.label.mockResolvedValue(null);
    expect(await mark({ v2Tier: "PUSH" })).toMatchObject({ v2: "PUSH", differs: false });
  });

  it("says when there was no answer", async () => {
    expect(await mark({ extraction: extraction(null) })).toMatchObject({
      v3: null,
      differs: false,
    });
  });

  it("a failure leaves the facts as they were read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.label.mockRejectedValue(new Error(SECRET));
    const given = extraction();
    const input = { userId: "owner", mail, v2Tier: "QUEUE", relationship: null, ms: 1, now: NOW };
    expect(await withBesideMark({ ...input, extraction: given })).toBe(given);
    expect(warn.mock.calls.flat().join(" ")).not.toContain(SECRET);
  });
});

const row = (v2: string, v3: string | null, ms = 1000, costUsd = 0.0005) => ({
  signals: { beside: { v2, v3, differs: v3 !== null && v2 !== v3, version: "v3.7", ms } },
  costUsd,
});

describe("the daily line", () => {
  it("counts pairs, rings, missing answers, seconds and cost", () => {
    const rows = [
      row("QUEUE", "PUSH", 900),
      row("QUEUE", "INFO", 1100),
      row("QUEUE", "INFO", 1200),
      row("PUSH", null, 9000),
      row("INFO", "INFO", 1000),
      { signals: {}, costUsd: null },
    ];
    expect(summarizeBeside(rows)).toEqual({
      versions: ["v3.7"],
      compared: 4,
      differ: 3,
      pairs: { "QUEUE>PUSH": 1, "QUEUE>INFO": 2 },
      rings: { v2: 1, v3: 2 },
      noAnswer: 1,
      notCompared: 1,
      seconds: { half: 1.1, p95: 9 },
      usd: 0.0025,
    });
    expect(summarizeBeside([])).toMatchObject({ compared: 0, seconds: { half: null, p95: null } });
  });

  it("is written once a day, for the whole day before, without an id", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    m.facts.mockResolvedValue([row("QUEUE", "PUSH")]);
    await logBesideDay("owner", NOW);
    await logBesideDay("owner", new Date("2026-12-26T20:00:00Z"));
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    expect(line).toContain("2026-12-25, cohort user 2");
    expect(line).not.toContain("owner");
    expect(m.facts.mock.calls[0][0].where).toMatchObject({
      userId: "owner",
      extractedAt: { gte: new Date("2026-12-25T00:00:00Z"), lt: new Date("2026-12-26T00:00:00Z") },
    });
    await logBesideDay("owner", new Date("2026-12-27T00:01:00Z"));
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("never rejects, tries again after a failure, and reads nothing for anyone else", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    m.facts.mockReset().mockRejectedValueOnce(new Error("down")).mockResolvedValue([]);
    await maybeLogBesideDay("owner");
    await maybeLogBesideDay("owner");
    expect(m.facts).toHaveBeenCalledTimes(2);
    await maybeLogBesideDay("stranger");
    expect(m.facts).toHaveBeenCalledTimes(2);
  });
});

describe("the owner's list", () => {
  beforeEach(() => {
    const ids = ["quiet", "ring", "gone"];
    m.facts.mockResolvedValue([
      { sourceId: "quiet", ...row("QUEUE", "INFO") },
      { sourceId: "ring", ...row("PUSH", "QUEUE") },
      { sourceId: "gone", ...row("QUEUE", "PUSH") },
    ]);
    m.mails.mockResolvedValue(ids.slice(0, 2).map((id) => ({ id, receivedAt: NOW })));
    m.labels.mockResolvedValue([{ sourceId: "quiet", outcome: "OVERRIDE:INFO" }]);
  });

  it("has ring differences first, the owner's own choice, and no deleted mail", async () => {
    const { items } = await loadBesideList("owner", NOW);
    expect(items).toEqual([
      { emailId: "ring", receivedAt: NOW.toISOString(), v2: "PUSH", v3: "QUEUE", yours: null },
      { emailId: "quiet", receivedAt: NOW.toISOString(), v2: "QUEUE", v3: "INFO", yours: "INFO" },
    ]);
    for (const call of [m.facts, m.mails, m.labels]) {
      expect(call.mock.lastCall?.[0].where.userId).toBe("owner");
    }
  });

  it("is a 404 for everyone outside the cohort, and for all while off", async () => {
    const app = Fastify();
    await app.register(laneBesideRoutes, { prefix: "/api/lane-beside" });
    const status = async () => (await app.inject({ url: "/api/lane-beside" })).statusCode;
    expect(await status()).toBe(200);
    m.user = "stranger";
    vi.stubEnv("LANE_BESIDE_V2", "true");
    expect(await status()).toBe(404);
    m.user = "owner";
    vi.stubEnv("LANE_BESIDE_V2", "");
    expect(await status()).toBe(404);
    await app.close();
  });
});

it("reads only a mark it knows", () => {
  expect(readBesideMark(null)).toBeNull();
  expect(readBesideMark({ beside: { v2: "AUTO", v3: "PUSH" } })).toBeNull();
  expect(readBesideMark({ beside: { v2: "QUEUE", v3: SECRET } })).toBeNull();
});
