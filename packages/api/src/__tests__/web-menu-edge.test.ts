import { describe, expect, it } from "vitest";
import { menuEdgeFix } from "../../../web/src/components/ui/menu-edge.js";

const room = { left: 696, right: 1250 };

describe("menuEdgeFix", () => {
  it("leaves a menu that fits alone", () => {
    expect(menuEdgeFix({ left: 900, right: 1124 }, { left: 1088, right: 1124 }, room)).toBeNull();
  });

  it("moves a right-aligned menu whose trigger wrapped to the left of the pane", () => {
    expect(menuEdgeFix({ left: 541, right: 765 }, { left: 729, right: 765 }, room)).toBe("left");
  });

  it("moves a left-aligned menu off the right side", () => {
    expect(menuEdgeFix({ left: 1200, right: 1424 }, { left: 1200, right: 1240 }, room)).toBe(
      "right",
    );
  });

  it("stays when the other edge would hide more", () => {
    const narrow = { left: 0, right: 200 };
    expect(menuEdgeFix({ left: -10, right: 214 }, { left: 178, right: 214 }, narrow)).toBeNull();
  });
});
