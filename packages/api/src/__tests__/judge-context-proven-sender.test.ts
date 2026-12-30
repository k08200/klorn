import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** JUDGE_ALERT_PUSH: the history that proves a machine sender. */
const mocks = vi.hoisted(() => ({ emails: vi.fn(), capture: vi.fn() }));
vi.mock("../db.js", () => ({
  db: {
    attentionItem: { findMany: vi.fn(async () => []) },
    emailMessage: { findMany: mocks.emails },
    emailRule: { findMany: vi.fn(async () => []) },
  },
  prisma: { user: { findUnique: vi.fn(async () => null) } },
}));
vi.mock("../report-db-failure.js", () => ({
  captureDbFailure: mocks.capture,
  logDbFailure: vi.fn(),
}));
vi.mock("../learning/trust-score.js", () => ({ getTrustScore: vi.fn(async () => null) }));
vi.mock("../learning/interaction-graph.js", () => ({
  getCachedInteractionNode: vi.fn(async () => null),
  getCachedInteractionGraph: vi.fn(async () => null),
  propagatedImportanceForDomain: vi.fn(() => 0),
}));

import { buildJudgeContext } from "../judge/judge-context.js";

const DAY = 86_400_000;
const ago = (days: number) => ({ receivedAt: new Date(Date.now() - days * DAY) });
const isProof = ({ where }: { where: { dmarcPass?: boolean } }) => where.dmarcPass === true;
const proofQueries = () => mocks.emails.mock.calls.map(([args]) => args).filter(isProof);
/** What the context says about a sender whose proven mails are `rows`. */
async function proven(rows: object[] | Error, from = "Hostlane <no-reply@hostlane.example>") {
  mocks.emails.mockImplementation(async (args) => {
    if (!isProof(args)) return [];
    if (rows instanceof Error) throw rows;
    return rows;
  });
  const context = await buildJudgeContext("founder", { from, subject: "x", excludeEmailId: "now" });
  return context.provenSender === true;
}

beforeEach(() => {
  mocks.emails.mockReset();
  mocks.capture.mockReset();
  vi.stubEnv("JUDGE_ALERT_PUSH", "cohort");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "founder");
});
afterEach(() => vi.unstubAllEnvs());

describe("a proven sender", () => {
  it("has three mails with a passed check, the first a month old", async () => {
    expect(await proven([ago(40), ago(20), ago(1)])).toBe(true);
    expect(await proven([ago(40), ago(20)])).toBe(false);
    expect(await proven([ago(9), ago(8), ago(7)])).toBe(false);
  });

  it("is looked up by exact address, without spam or the mail being judged", async () => {
    await proven([]);
    expect(proofQueries()[0].where).toMatchObject({
      userId: "founder",
      fromAddress: "no-reply@hostlane.example",
      NOT: { labels: { hasSome: ["SPAM", "TRASH"] } },
      id: { not: "now" },
    });
  });

  it("is not looked up for a person, or with the flag closed", async () => {
    expect(await proven([ago(40), ago(20), ago(1)], "Dana <dana@shop.example>")).toBe(false);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    expect(await proven([ago(40), ago(20), ago(1)])).toBe(false);
    expect(proofQueries()).toEqual([]);
  });

  it("is nobody when the lookup fails, and the failure is reported", async () => {
    expect(await proven(new Error("db"))).toBe(false);
    expect(mocks.capture).toHaveBeenCalled();
  });
});
