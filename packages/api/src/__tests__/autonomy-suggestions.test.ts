/**
 * Suggestions for per-contact consent (epic #1844): the sent history only
 * ever SUGGESTS whom the user might approve; it never grants. A contact
 * qualifies with at least AUTO_MODE_MIN_SENT_EVIDENCE sends where it was the
 * sole To, at least AUTO_MODE_MIN_AUTHORED_SENDS of them provably human-written
 * (Klorn saw the user send or approve it, or it started its own Gmail thread).
 * A contact the user already approved, or approved and then revoked, is never
 * suggested again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sentFindMany = vi.hoisted(() => vi.fn());
const grantFindMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({
  db: { sentMessage: { findMany: sentFindMany } },
  prisma: { contactAutonomyGrant: { findMany: grantFindMany } },
}));

import {
  loadSuggestions,
  SUGGESTION_SCAN_LIMIT,
  suggestionsFromSentRows,
} from "../agentcore/autonomy-suggestions.js";
import { SENT_EVIDENCE_WHERE } from "../judge/v3/relationship-loader.js";

type Row = {
  gmailId: string;
  threadId: string | null;
  to: string;
  origin: string | null;
  inbox: string;
};
let n = 0;
/** A Sent-scan reply (origin null) in someone else's thread. */
const reply = (to: string, over: Partial<Row> = {}): Row => {
  n += 1;
  return { gmailId: `m${n}`, threadId: `t${n}x`, to, origin: null, inbox: "primary", ...over };
};
/** A Sent-scan send that started its own Gmail thread. */
const started = (to: string, over: Partial<Row> = {}): Row => {
  n += 1;
  return { gmailId: `m${n}`, threadId: `m${n}`, to, origin: null, inbox: "primary", ...over };
};

beforeEach(() => {
  sentFindMany.mockReset();
  grantFindMany.mockReset();
  grantFindMany.mockResolvedValue([]);
});

describe("suggestionsFromSentRows", () => {
  it("suggests a contact with enough sole-To sends, one of them human-written", () => {
    const rows = [started("Jane <jane@example.com>"), reply("JANE@example.com")];
    expect(suggestionsFromSentRows(rows, new Set())).toEqual([
      { inbox: "primary", address: "jane@example.com", sends: 2, authored: 1 },
    ]);
  });

  it("does not suggest from auto-responder replies alone, or from too few sends", () => {
    const rows = [reply("a@x.com"), reply("a@x.com"), reply("a@x.com"), started("b@x.com")];
    expect(suggestionsFromSentRows(rows, new Set())).toEqual([]);
  });

  it("ignores group sends and anything that is not one plain ASCII mailbox", () => {
    const rows = [
      started("jane@example.com, bob@example.com"),
      started("jane@example.com, bob@example.com"),
      started("Kate@example.com"),
      started("Kate@example.com"),
    ];
    expect(suggestionsFromSentRows(rows, new Set())).toEqual([]);
  });

  it("keeps inboxes apart: consent is per inbox", () => {
    const rows = [
      started("jane@example.com"),
      reply("jane@example.com", { inbox: "lia-1" }),
      started("jane@example.com", { inbox: "lia-1" }),
      reply("jane@example.com", { inbox: "lia-1" }),
    ];
    expect(suggestionsFromSentRows(rows, new Set())).toEqual([
      { inbox: "lia-1", address: "jane@example.com", sends: 3, authored: 1 },
    ]);
  });

  it("never re-suggests a contact that has any grant row on that inbox", () => {
    const rows = [started("jane@example.com"), reply("jane@example.com")];
    expect(suggestionsFromSentRows(rows, new Set(["primary\u0000jane@example.com"]))).toEqual([]);
  });

  it("orders by how often the user wrote to them", () => {
    const rows = [
      started("a@x.com"),
      reply("a@x.com"),
      started("b@x.com"),
      reply("b@x.com"),
      reply("b@x.com"),
    ];
    expect(suggestionsFromSentRows(rows, new Set()).map((s) => s.address)).toEqual([
      "b@x.com",
      "a@x.com",
    ]);
  });
});

describe("loadSuggestions", () => {
  it("reads only the user's evidence sends, newest first, bounded", async () => {
    sentFindMany.mockResolvedValue([]);
    await loadSuggestions("u1");
    const args = sentFindMany.mock.calls[0]?.[0];
    expect(args.where).toEqual({ userId: "u1", ...SENT_EVIDENCE_WHERE });
    expect(args.orderBy).toEqual({ sentAt: "desc" });
    expect(args.take).toBe(SUGGESTION_SCAN_LIMIT);
  });

  it("excludes contacts with any grant row (active or revoked)", async () => {
    sentFindMany.mockResolvedValue([
      started("jane@example.com"),
      reply("jane@example.com"),
      started("bob@example.com"),
      reply("bob@example.com"),
    ]);
    grantFindMany.mockResolvedValue([{ inbox: "primary", address: "jane@example.com" }]);
    await expect(loadSuggestions("u1")).resolves.toEqual([
      { inbox: "primary", address: "bob@example.com", sends: 2, authored: 1 },
    ]);
    expect(grantFindMany.mock.calls[0]?.[0]).toEqual({
      where: { userId: "u1" },
      select: { inbox: true, address: true },
    });
  });
});
