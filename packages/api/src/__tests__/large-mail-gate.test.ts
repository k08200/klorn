import { describe, expect, it } from "vitest";
import { enterLargeForward, isLargeForward, LARGE_FILES_BYTES } from "../mail/large-mail-gate.js";

describe("one large forward at a time", () => {
  it("counts the files together, and an unknown size as large", () => {
    expect(isLargeForward([])).toBe(false);
    expect(isLargeForward([LARGE_FILES_BYTES])).toBe(false);
    expect(isLargeForward([LARGE_FILES_BYTES, 1])).toBe(true);
    expect(isLargeForward([null])).toBe(true);
  });

  it("lets the next in when the first leaves, in order, and gives up after its wait", async () => {
    const first = await enterLargeForward();
    expect(await enterLargeForward(10)).toBeNull();
    const order: string[] = [];
    const second = enterLargeForward().then((leave) => {
      order.push("second");
      return leave;
    });
    const third = enterLargeForward().then((leave) => {
      order.push("third");
      return leave;
    });
    first?.();
    first?.();
    const leave = await second;
    expect(order).toEqual(["second"]);
    leave?.();
    (await third)?.();
    expect(order).toEqual(["second", "third"]);
  });
});
