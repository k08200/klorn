import { expect, it } from "vitest";
import { TAB_TEXT_MAX, tabTextCap } from "./text-size";

it("tab names follow the text size up to the cap, then stop", () => {
  expect(tabTextCap(0.85)).toBe(1);
  expect(tabTextCap(TAB_TEXT_MAX)).toBe(1);
  expect(tabTextCap(2) * 2).toBeCloseTo(TAB_TEXT_MAX);
  expect(tabTextCap(Number.NaN)).toBe(1);
});
