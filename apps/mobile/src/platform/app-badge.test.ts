import { describe, expect, it } from "vitest";
import { appBadgeCount } from "./app-badge";

describe("appBadgeCount", () => {
  it("adds PUSH mail and approvals waiting", () => {
    expect(appBadgeCount(3, 2)).toBe(5);
    expect(appBadgeCount(0, 0)).toBe(0);
  });

  it("is exact past 99 (the icon draws its own overflow)", () => {
    expect(appBadgeCount(120, 4)).toBe(124);
  });

  it("never goes negative or fractional", () => {
    expect(appBadgeCount(-1, 2)).toBe(2);
    expect(appBadgeCount(1.7, 0)).toBe(1);
  });
});
