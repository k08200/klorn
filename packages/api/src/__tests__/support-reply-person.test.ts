/** What the owner does with the replies that lie ready decides what goes alone next time. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({
  prisma: { pendingAction: { findMany } },
  db: { pendingAction: { findMany } },
}));

import { EDITED_SENT_RESULT, expiredResult } from "../agentcore/approval-outcome.js";
import { SUPERSEDED_RESULT } from "../agentcore/superseded-proposal.js";
import { deedsOf, learnedOf, WHY_NOT } from "../support-reply/person.js";

const NOW = Date.parse("2027-03-20T10:00:00Z");
const DAY = 86_400_000;
const SHOP = "help@shop.example";
const TEXT = `Hello Bea,

On 1 March I was told: “£210 is back by 10 March.” Thank you for checking.

Kind regards,
Ada Quill`;

interface Row {
  to?: string;
  kind?: string;
  days?: number;
  sent?: string;
  reason?: string;
}
const row = (
  did: "sent" | "edited" | "refused" | "expired" | "outdated",
  { to = SHOP, kind = "ask_again", days = 1, sent = TEXT, reason }: Row = {},
) => ({
  status: did === "sent" ? "EXECUTED" : "REJECTED",
  result: {
    sent: '{"id":"m1"}',
    edited: EDITED_SENT_RESULT,
    refused: null,
    expired: expiredResult(72),
    outdated: SUPERSEDED_RESULT,
  }[did],
  rejectionReason: reason ?? null,
  toolArgs: { support_reply: true, body: sent },
  updatedAt: new Date(NOW - days * DAY),
  message: {
    metadata: {
      supportReply: { emailId: "e1", to, points: [], reply: kind, text: TEXT, lang: "en" },
    },
  },
});
const lets = async (to = SHOP, kind = "ask_again") => (await learnedOf("u1", NOW)).letsGo(to, kind);
const say = async (address = SHOP, lang = "en") =>
  (await learnedOf("u1", NOW)).say(TEXT, { address, lang });
const was = (...rows: unknown[]) => findMany.mockResolvedValue(rows);

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([]);
});

describe("what is learned from a reply that lay ready", () => {
  it("starts with everything that the common limits allow, for every account", async () => {
    expect(await lets()).toBe(true);
    expect(await say()).toBe(TEXT);
    expect(findMany.mock.calls[0]?.[0].where.userId).toBe("u1");
  });

  it.each([
    ["refused", row("refused")],
    ["sent from the composer", row("edited")],
    ["sent with another sum", row("sent", { sent: TEXT.replace("£210", "£120") })],
  ])("shows the next one first after one was %s, there and for that kind", async (_what, slip) => {
    was(slip);
    expect(await lets()).toBe(false);
    expect(await lets("help@other.example")).toBe(true);
    expect(await lets(SHOP, "thanks")).toBe(true);
  });

  it("does not stop: one sent as written, and it answers alone again", async () => {
    was(row("sent", { days: 1 }), row("refused", { days: 3 }));
    expect(await lets()).toBe(true);
  });

  it("goes on and writes in their words when only the wording was changed", async () => {
    was(row("sent", { sent: TEXT.replace("Thank you for checking.", "Cheers, much obliged!") }));
    expect(await lets()).toBe(true);
    expect(await say()).toContain("10 March.” Cheers, much obliged!");
    expect(await say("help@other.example")).toBe(TEXT);
    expect(await say(SHOP, "ko")).toBe(TEXT);
  });

  it("keeps out for good only where they write themselves", async () => {
    const reason = WHY_NOT.ko?.answers.find(([, code]) => code === "mine_to_write")?.[0];
    was(row("sent", { days: 1 }), row("refused", { days: 90, reason }));
    expect(await lets()).toBe(false);
    expect(await lets("help@other.example")).toBe(true);
  });

  it("learns nothing from a reply that expired or was outdated", async () => {
    was(row("expired"), row("outdated"));
    expect(await deedsOf("u1", NOW)).toEqual([]);
  });

  it("never lets personal data go, and waits when the past cannot be read", async () => {
    expect(await lets(SHOP, "give")).toBe(false);
    findMany.mockRejectedValue(new Error("no database"));
    expect(await lets()).toBe(false);
    expect(await say()).toBe(TEXT);
  });
});
