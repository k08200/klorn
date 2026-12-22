import { describe, expect, it } from "vitest";
import { tabCounts } from "./nav-items";

describe("tabCounts", () => {
  it("shell v3: needs-you on Today is the only number", () => {
    expect(tabCounts({ shellV3: true, needsYou: 5, push: 2, approvals: 3 })).toEqual([
      { tab: "today", kind: "needsYou", count: 5 },
    ]);
  });

  it("shell v3: nothing while needs-you is unknown or zero", () => {
    expect(tabCounts({ shellV3: true, needsYou: null, push: 2, approvals: 3 })).toEqual([]);
    expect(tabCounts({ shellV3: true, needsYou: 0, push: 2, approvals: 3 })).toEqual([]);
  });

  it("legacy shell: PUSH on Mail, approvals on Assistant, zero hidden", () => {
    expect(tabCounts({ shellV3: false, needsYou: 9, push: 2, approvals: 3 })).toEqual([
      { tab: "mail", kind: "push", count: 2 },
      { tab: "assistant", kind: "approvals", count: 3 },
    ]);
    expect(tabCounts({ shellV3: false, needsYou: null, push: 0, approvals: 1 })).toEqual([
      { tab: "assistant", kind: "approvals", count: 1 },
    ]);
  });

  it("is exact past 99 (the badge text and the icon draw their own overflow)", () => {
    expect(tabCounts({ shellV3: true, needsYou: 120, push: 0, approvals: 0 })).toEqual([
      { tab: "today", kind: "needsYou", count: 120 },
    ]);
  });

  it("never a negative or fractional number", () => {
    expect(tabCounts({ shellV3: false, needsYou: null, push: -4, approvals: 2.7 })).toEqual([
      { tab: "assistant", kind: "approvals", count: 2 },
    ]);
  });
});
