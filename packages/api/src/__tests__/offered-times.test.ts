/**
 * Times a mail offers for a meeting, read from its stored v3 facts for the
 * People home's calendar: ahead only, never for an invitation, no model call.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => {
  const prisma = { attentionFacts: { findMany } };
  return { prisma, db: prisma };
});

import { FACTS_VERSION } from "../judge/v3/facts-schema.js";
import { MAX_OFFERED_TIMES, offeredTimesByEmail } from "../judge/v3/offered-times.js";

const NOW = new Date("2026-12-23T02:00:00.000Z");
const row = (event: unknown, extra: Record<string, unknown> = {}) => ({
  sourceId: "e-1",
  factsVersion: FACTS_VERSION,
  factsSource: "llm",
  facts: {
    asks: [],
    addressedTo: "me_direct",
    threadTurn: "none",
    event,
    transaction: null,
    risk: [],
    kind: "personal",
    ambiguous: false,
  },
  certainFields: [],
  signals: null,
  relationship: null,
  ...extra,
});
const event = (proposedTimes: string[], hasInvite = false) => ({
  proposedTimes,
  hasInvite,
  conflict: null,
});

describe("offeredTimesByEmail", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("gives the times still ahead, soonest first, once each", async () => {
    findMany.mockResolvedValue([
      row(
        event([
          "2026-12-28T15:00:00+09:00",
          "2026-12-28T14:00:00+09:00",
          "2026-12-28T05:00:00Z",
          "2026-12-22T14:00:00+09:00",
        ]),
      ),
    ]);
    const found = await offeredTimesByEmail("u-1", ["e-1"], NOW);
    expect(found.get("e-1")).toEqual(["2026-12-28T05:00:00.000Z", "2026-12-28T06:00:00.000Z"]);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ userId: "u-1", source: "EMAIL" });
  });

  it("leaves out an invitation, no event, only past times and facts of another version", async () => {
    for (const one of [
      row(event(["2026-12-28T05:00:00Z"], true)),
      row(null),
      row(event(["2026-12-20T05:00:00Z"])),
      row(event(["2026-12-28T05:00:00Z"]), { factsVersion: FACTS_VERSION + 1 }),
    ]) {
      findMany.mockResolvedValue([one]);
      expect((await offeredTimesByEmail("u-1", ["e-1"], NOW)).size).toBe(0);
    }
  });

  it("stops at a handful, and asks nothing for no mail", async () => {
    findMany.mockResolvedValue([
      row(event(Array.from({ length: 8 }, (_, i) => `2026-12-28T0${i + 1}:00:00Z`))),
    ]);
    expect((await offeredTimesByEmail("u-1", ["e-1"], NOW)).get("e-1")?.length).toBeLessThanOrEqual(
      MAX_OFFERED_TIMES,
    );
    findMany.mockClear();
    await offeredTimesByEmail("u-1", [], NOW);
    expect(findMany).not.toHaveBeenCalled();
  });
});
