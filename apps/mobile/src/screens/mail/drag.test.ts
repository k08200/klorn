import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelMailDrag,
  endMailDrag,
  isMailDragging,
  laneAt,
  moveMailDrag,
  setLaneDropHandler,
  startMailDrag,
} from "./drag";

// No DOM here: stand in elementFromPoint with a lane map by x.
function stubDocument(lanes: Record<number, string | undefined>) {
  const at = (x: number) => {
    const lane = lanes[x];
    return lane ? { closest: () => ({ dataset: { laneDrop: lane } }) } : { closest: () => null };
  };
  vi.stubGlobal("document", { elementFromPoint: (x: number) => at(x) });
  vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
}

afterEach(() => {
  cancelMailDrag();
  vi.unstubAllGlobals();
});

describe("mail drag", () => {
  it("drops on the lane under the pointer", () => {
    stubDocument({ 10: "INFO", 20: "SILENT" });
    const drop = vi.fn();
    const off = setLaneDropHandler(drop);
    startMailDrag(["a", "b"], "2 emails", 0, 0);
    expect(isMailDragging()).toBe(true);
    moveMailDrag(10, 0);
    endMailDrag(20, 0);
    expect(drop).toHaveBeenCalledWith(["a", "b"], "SILENT");
    expect(isMailDragging()).toBe(false);
    off();
  });

  it("letting go off a lane, or cancelling, drops nothing", () => {
    stubDocument({ 10: "INFO" });
    const drop = vi.fn();
    const off = setLaneDropHandler(drop);
    startMailDrag(["a"], "Hi", 0, 0);
    endMailDrag(5, 0);
    startMailDrag(["a"], "Hi", 0, 0);
    cancelMailDrag();
    endMailDrag(10, 0);
    expect(drop).not.toHaveBeenCalled();
    off();
  });

  it("only knows the five lanes", () => {
    stubDocument({ 1: "ALL", 2: "AUTO", 3: "MEETING" });
    expect(laneAt(1, 0)).toBeNull();
    expect(laneAt(2, 0)).toBeNull();
    expect(laneAt(3, 0)).toBe("MEETING");
  });

  it("a stale unregister leaves the newer handler", () => {
    stubDocument({ 10: "QUEUE" });
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = setLaneDropHandler(first);
    const offSecond = setLaneDropHandler(second);
    offFirst();
    startMailDrag(["x"], "x", 0, 0);
    endMailDrag(10, 0);
    expect(second).toHaveBeenCalledWith(["x"], "QUEUE");
    expect(first).not.toHaveBeenCalled();
    offSecond();
  });

  it("starts nothing for no rows", () => {
    stubDocument({});
    startMailDrag([], "", 0, 0);
    expect(isMailDragging()).toBe(false);
  });
});
