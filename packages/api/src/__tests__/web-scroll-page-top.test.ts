import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollPageTop } from "../../../web/src/lib/scroll-page-top";

afterEach(() => vi.unstubAllGlobals());

describe("scrollPageTop", () => {
  it("resets the window, and the body that scrolls under Klorn's own title bar", () => {
    const scrollTo = vi.fn();
    const body = { scrollTop: 640 };
    vi.stubGlobal("window", { scrollTo });
    vi.stubGlobal("document", { body });
    scrollPageTop();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(body.scrollTop).toBe(0);
  });
});
