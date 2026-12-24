import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { copyCodeOf } from "./copy-code";

const CODE = "482913";

describe("copyCodeOf", () => {
  it("reads the mail's code and hands it to the clipboard", async () => {
    const read = vi.fn(async () => ({ code: CODE }));
    const write = vi.fn(async () => {});
    expect(await copyCodeOf("e1", read, write)).toBe("copied");
    expect(read).toHaveBeenCalledExactlyOnceWith("e1");
    expect(write).toHaveBeenCalledExactlyOnceWith(CODE);
  });

  it("copies nothing when the code is gone or the server cannot be reached", async () => {
    const write = vi.fn(async () => {});
    const gone = async () => Promise.reject(new ApiError("http", 404, "gone", null));
    const offline = async () => Promise.reject(new ApiError("network", 0, "offline", null));
    expect(await copyCodeOf("e1", gone, write)).toBe("gone");
    expect(await copyCodeOf("e1", offline, write)).toBe("failed");
    expect(await copyCodeOf("e1", async () => ({ code: "" }), write)).toBe("failed");
    expect(write).not.toHaveBeenCalled();
  });

  it("says so when the phone refuses the clipboard, without the code in the outcome", async () => {
    const write = async () => Promise.reject(new Error(`no: ${CODE}`));
    expect(await copyCodeOf("e1", async () => ({ code: CODE }), write)).toBe("failed");
  });

  it("a double tap asks once, and a later tap asks again", async () => {
    let answer: (r: { code: string }) => void = () => {};
    const read = vi.fn(() => new Promise<{ code: string }>((r) => (answer = r)));
    const write = vi.fn(async () => {});
    const first = copyCodeOf("e1", read, write);
    expect(await copyCodeOf("e1", read, write)).toBeNull();
    answer({ code: CODE });
    expect(await first).toBe("copied");
    expect(read).toHaveBeenCalledOnce();
    const again = copyCodeOf("e1", read, write);
    answer({ code: CODE });
    expect(await again).toBe("copied");
    expect(read).toHaveBeenCalledTimes(2);
  });
});
