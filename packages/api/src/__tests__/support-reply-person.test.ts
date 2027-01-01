/** What the owner does with the replies that lie ready decides what goes alone next time. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({
  prisma: { pendingAction: { findMany } },
  db: { pendingAction: { findMany } },
}));

import { EDITED_SENT_RESULT, expiredResult } from "../agentcore/approval-outcome.js";
import { SUPERSEDED_RESULT } from "../agentcore/superseded-proposal.js";
import { deedsOf, personLetsItGo } from "../support-reply/person.js";

const NOW = Date.parse("2027-03-20T10:00:00Z");
const DAY = 86_400_000;
const SHOP = "help@shop.example";

const row = (did: "sent" | "edited" | "refused" | "expired" | "outdated", p = {}) => {
  const {
    to = SHOP,
    kind = "ask_again",
    days = 1,
  } = p as {
    to?: string;
    kind?: string;
    days?: number;
  };
  const result = {
    sent: '{"id":"m1"}',
    edited: EDITED_SENT_RESULT,
    refused: null,
    expired: expiredResult(72),
    outdated: SUPERSEDED_RESULT,
  }[did];
  return {
    status: did === "sent" ? "EXECUTED" : "REJECTED",
    result,
    updatedAt: new Date(NOW - days * DAY),
    message: { metadata: { supportReply: { emailId: "e1", to, points: [], reply: kind } } },
  };
};
const lets = (to = SHOP, kind = "ask_again") => personLetsItGo("u1", to, kind, NOW);

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([]);
});

describe("what this person lets go alone", () => {
  it("starts with everything that the common limits allow, for every account", async () => {
    expect(await lets()).toBe(true);
    expect(findMany.mock.calls[0]?.[0].where.userId).toBe("u1");
  });

  it.each([
    "refused",
    "edited",
  ] as const)("waits again at that house after one was %s", async (did) => {
    findMany.mockResolvedValue([row(did)]);
    expect(await lets()).toBe(false);
    // Another house and another kind are not meant.
    expect(await lets("help@other.example")).toBe(true);
    expect(await lets(SHOP, "thanks")).toBe(true);
  });

  it("writes nothing alone to a house where two kinds were refused", async () => {
    findMany.mockResolvedValue([row("refused"), row("refused", { kind: "refund_late" })]);
    expect(await lets(SHOP, "thanks")).toBe(false);
  });

  it("opens again with time and with replies sent as written", async () => {
    const sent = Array.from({ length: 8 }, (_, i) => row("sent", { days: 2 + i }));
    findMany.mockResolvedValue([row("refused", { days: 60 }), ...sent]);
    expect(await lets()).toBe(true);
  });

  it("learns nothing from a reply that expired or was outdated, or has no kind", async () => {
    const old = {
      ...row("refused"),
      message: { metadata: { supportReply: { emailId: "e", to: SHOP } } },
    };
    findMany.mockResolvedValue([row("expired"), row("outdated"), old]);
    expect(await deedsOf("u1", NOW)).toEqual([]);
    expect(await lets()).toBe(true);
  });

  it("never lets personal data go, and waits when the past cannot be read", async () => {
    expect(await lets(SHOP, "give")).toBe(false);
    findMany.mockRejectedValue(new Error("no database"));
    expect(await lets()).toBe(false);
  });
});
