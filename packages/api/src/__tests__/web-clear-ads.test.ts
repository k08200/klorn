import type { AdsPlan } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { chosenAds } from "../../../web/src/lib/clear-ads.js";

const plan: AdsPlan = {
  planId: "p",
  idsHash: "h",
  count: 7,
  more: false,
  senders: [
    { address: "a@x.example", name: "A", count: 4, unsubscribable: true },
    { address: "b@x.example", name: null, count: 2, unsubscribable: false },
    { address: "c@x.example", name: "C", count: 1, unsubscribable: true },
  ],
};

describe("what is left of the advertising once senders are taken out", () => {
  it("counts the mails and the senders that can be unsubscribed", () => {
    expect(chosenAds(plan, new Set())).toEqual({ mails: 7, unsubscribable: 2 });
    expect(chosenAds(plan, new Set(["a@x.example"]))).toEqual({ mails: 3, unsubscribable: 1 });
    expect(chosenAds(plan, new Set(plan.senders.map((one) => one.address)))).toEqual({
      mails: 0,
      unsubscribable: 0,
    });
  });
});
