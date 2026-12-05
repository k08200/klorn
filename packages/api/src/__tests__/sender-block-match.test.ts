/**
 * docs/design/mail-cleanup-actions.md (PR4): what a block can name and which
 * block a sender falls under.
 *   - an exact address by default (decision 3), a domain only when it is not a
 *     public mailbox domain, both lowercased and matched by equality;
 *   - an exact address beats its domain; a block with no account covers every
 *     account (decision 2);
 *   - the pin a block writes is shaped for the judge's pin matcher.
 */

import { describe, expect, it } from "vitest";
import { pinnedTierFromRules } from "../mail/pin-match.js";
import {
  ACTION_OF_MODE,
  blockPinConditions,
  blockPinName,
  matchingBlock,
  normalizeBlockValue,
  utcDayKey,
} from "../mail/sender-block-match.js";

describe("normalizeBlockValue", () => {
  it("stores the bare lowercased address of a sender, display name dropped", () => {
    expect(normalizeBlockValue("SENDER", "Shop News <News@Shop.Example>")).toEqual({
      ok: true,
      value: "news@shop.example",
    });
  });

  it("stores a bare lowercased domain, a leading @ dropped", () => {
    expect(normalizeBlockValue("DOMAIN", "@Shop.Example")).toEqual({
      ok: true,
      value: "shop.example",
    });
  });

  it.each([
    "gmail.com",
    "NAVER.COM",
    "@outlook.com",
    "qq.com",
  ])("refuses the public mailbox domain %s", (domain) => {
    expect(normalizeBlockValue("DOMAIN", domain)).toEqual({ ok: false, refused: "PUBLIC_DOMAIN" });
  });

  it("still blocks one exact address at a public mailbox domain", () => {
    expect(normalizeBlockValue("SENDER", "spammer@gmail.com")).toEqual({
      ok: true,
      value: "spammer@gmail.com",
    });
  });

  it.each([
    ["SENDER", "not an address"],
    ["SENDER", "a@b"],
    ["DOMAIN", "localhost"],
    ["DOMAIN", "a b.example"],
    ["DOMAIN", "%.example"],
  ] as const)("refuses %s %s", (scope, raw) => {
    expect(normalizeBlockValue(scope, raw)).toEqual({ ok: false, refused: "INVALID_VALUE" });
  });
});

describe("matchingBlock", () => {
  const sender = {
    id: "s",
    scope: "SENDER",
    value: "news@shop.example",
    linkedInboxAccountId: null,
  };
  const domain = { id: "d", scope: "DOMAIN", value: "shop.example", linkedInboxAccountId: null };

  it("prefers the exact address over its domain", () => {
    expect(matchingBlock([domain, sender], "News@Shop.Example", null)?.id).toBe("s");
    expect(matchingBlock([domain, sender], "deals@shop.example", null)?.id).toBe("d");
  });

  it("matches by equality, never as a substring or a subdomain", () => {
    expect(matchingBlock([domain], "a@mail.shop.example", null)).toBeNull();
    expect(matchingBlock([domain], "a@notshop.example", null)).toBeNull();
    expect(matchingBlock([sender], "xnews@shop.example", null)).toBeNull();
  });

  it("never matches a public mailbox domain, even if a row names one", () => {
    const publicRow = { id: "p", scope: "DOMAIN", value: "gmail.com", linkedInboxAccountId: null };
    expect(matchingBlock([publicRow], "stranger@gmail.com", null)).toBeNull();
  });

  it("covers every account without one, and only its account with one", () => {
    const linked = { ...sender, id: "l", linkedInboxAccountId: "acc-2" };
    expect(matchingBlock([sender], "news@shop.example", "acc-9")?.id).toBe("s");
    expect(matchingBlock([linked], "news@shop.example", "acc-2")?.id).toBe("l");
    expect(matchingBlock([linked], "news@shop.example", null)).toBeNull();
    expect(matchingBlock([linked], "news@shop.example", "acc-9")).toBeNull();
  });

  it("matches nothing for an empty sender", () => {
    expect(matchingBlock([sender, domain], "", null)).toBeNull();
  });
});

describe("the pin a block writes", () => {
  it("is named Block: … and read by the judge as Silent at rank 0", () => {
    expect(blockPinName("SENDER", "news@shop.example")).toBe("Block: news@shop.example");
    expect(blockPinName("DOMAIN", "shop.example")).toBe("Block: @shop.example");
    const rules = [
      { conditions: blockPinConditions("DOMAIN", "shop.example"), actionValue: "SILENT" },
    ];
    expect(pinnedTierFromRules(rules, "deals@shop.example")).toBe("SILENT");
    const exact = [
      { conditions: blockPinConditions("SENDER", "news@shop.example"), actionValue: "SILENT" },
    ];
    expect(pinnedTierFromRules(exact, "News@Shop.Example")).toBe("SILENT");
  });
});

describe("modes and days", () => {
  it("maps each mode to its clean-up action, Spam first", () => {
    expect(ACTION_OF_MODE).toEqual({ SPAM: "spam", TRASH: "trash", ARCHIVE: "archive" });
  });

  it("keys arrival batches by UTC day", () => {
    expect(utcDayKey(new Date("2026-12-05T23:59:59.999Z"))).toBe("2026-12-05");
    expect(utcDayKey(new Date("2026-12-06T00:00:00.000Z"))).toBe("2026-12-06");
  });
});
