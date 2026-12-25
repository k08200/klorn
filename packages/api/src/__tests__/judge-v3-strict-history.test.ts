/**
 * JUDGE_V3_STRICT_HISTORY (default OFF): which stored mail may make a sender
 * "known" for the v3 relationship snapshot. The database is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
const findFirst = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => {
  const db = { emailMessage: { findMany, findFirst } };
  return { db, prisma: db };
});

import {
  isStrictSenderHistoryOpenTo,
  prismaRelationshipDeps,
  strictHistoryWhere,
} from "../judge/v3/relationship-loader.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([]);
  findFirst.mockReset().mockResolvedValue({ linkedInboxAccountId: "inbox-2" });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const whereOf = () => findMany.mock.calls[0][0].where;

describe("flag", () => {
  it("is off by default, on for everyone, or the cohort only", () => {
    expect(isStrictSenderHistoryOpenTo("u1")).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_V3_STRICT_HISTORY).toBe(false);
    vi.stubEnv("JUDGE_V3_STRICT_HISTORY", "true");
    expect(isStrictSenderHistoryOpenTo("u1")).toBe(true);
    vi.stubEnv("JUDGE_V3_STRICT_HISTORY", "cohort");
    expect(isStrictSenderHistoryOpenTo("u1")).toBe(false);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1");
    expect(isStrictSenderHistoryOpenTo("u1")).toBe(true);
    expect(isStrictSenderHistoryOpenTo("u2")).toBe(false);
  });
});

describe("inboundFrom", () => {
  it("off: the query is the one main runs, and the mailbox is not looked up", async () => {
    await prismaRelationshipDeps.inboundFrom("u1", "billing@vendor.example", "mail-9");
    expect(findFirst).not.toHaveBeenCalled();
    expect(whereOf()).toEqual({
      userId: "u1",
      from: { contains: "billing@vendor.example", mode: "insensitive" },
      id: { not: "mail-9" },
    });
    expect(findMany.mock.calls[0][0].take).toBe(500);
  });

  it("on: failed-DMARC, Spam and Trash mail do not count, and only the same mailbox does", async () => {
    vi.stubEnv("JUDGE_V3_STRICT_HISTORY", "true");
    vi.stubEnv("SENDER_ADDRESS_INDEX_ENABLED", "true");
    await prismaRelationshipDeps.inboundFrom("u1", "billing@vendor.example", "mail-9");
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "mail-9", userId: "u1" },
      select: { linkedInboxAccountId: true },
    });
    expect(whereOf()).toEqual({
      userId: "u1",
      fromAddress: "billing@vendor.example",
      NOT: [{ dmarcPass: false }, { labels: { hasSome: ["SPAM", "TRASH"] } }],
      linkedInboxAccountId: "inbox-2",
      id: { not: "mail-9" },
    });
    // Still one bounded query for the history.
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].take).toBe(500);
  });

  it("on: the primary mailbox is null, which is a condition, not 'any mailbox'", async () => {
    vi.stubEnv("JUDGE_V3_STRICT_HISTORY", "true");
    findFirst.mockResolvedValue({ linkedInboxAccountId: null });
    await prismaRelationshipDeps.inboundFrom("u1", "billing@vendor.example", "mail-9");
    expect(whereOf().linkedInboxAccountId).toBeNull();
    expect("linkedInboxAccountId" in whereOf()).toBe(true);
  });

  it("on: with no judged mail, or one that is not this user's, no mailbox condition is added", async () => {
    vi.stubEnv("JUDGE_V3_STRICT_HISTORY", "true");
    await prismaRelationshipDeps.inboundFrom("u1", "billing@vendor.example");
    expect(findFirst).not.toHaveBeenCalled();
    expect("linkedInboxAccountId" in whereOf()).toBe(false);
    findMany.mockClear();
    findFirst.mockResolvedValue(null);
    await prismaRelationshipDeps.inboundFrom("u1", "billing@vendor.example", "someone-elses-mail");
    expect("linkedInboxAccountId" in whereOf()).toBe(false);
    expect(whereOf().NOT).toHaveLength(2);
  });
});

describe("strictHistoryWhere", () => {
  it("keeps mail with no DMARC verdict (providers that give none)", () => {
    // NOT dmarcPass=false leaves both true and null rows in.
    expect(strictHistoryWhere(undefined).NOT[0]).toEqual({ dmarcPass: false });
  });
});
