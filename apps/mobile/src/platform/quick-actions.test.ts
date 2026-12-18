import { describe, expect, it } from "vitest";
import { oneShot } from "../app/requests";
import { parseQuickAction } from "./quick-actions";

describe("parseQuickAction", () => {
  it("reads the long-press and Siri actions", () => {
    expect(parseQuickAction("ai.klorn.app://quick/compose")).toBe("compose");
    expect(parseQuickAction("ai.klorn.app://quick/approvals")).toBe("approvals");
    expect(parseQuickAction("ai.klorn.app://quick/search")).toBe("search");
    expect(parseQuickAction("ai.klorn.app://quick/urgent")).toBe("urgent");
    expect(parseQuickAction("ai.klorn.app://quick/calendar")).toBe("calendar");
  });

  it("ignores everything else", () => {
    expect(parseQuickAction("ai.klorn.app://quick/send")).toBeNull();
    expect(parseQuickAction("ai.klorn.app://quick/")).toBeNull();
    expect(parseQuickAction("ai.klorn.app://quick/compose/extra")).toBeNull();
    expect(parseQuickAction("ai.klorn.app://link-complete?h=abc")).toBeNull();
    expect(parseQuickAction("https://klorn.ai/quick/compose")).toBeNull();
    expect(parseQuickAction("other.app://quick/compose")).toBeNull();
    expect(parseQuickAction("not a url")).toBeNull();
  });
});

describe("oneShot", () => {
  it("is taken once per request", () => {
    const r = oneShot();
    expect(r.take()).toBe(false);
    r.request();
    expect(r.take()).toBe(true);
    expect(r.take()).toBe(false);
  });

  it("tells a listener, which can take it right away", () => {
    const r = oneShot();
    const taken: boolean[] = [];
    const off = r.on(() => taken.push(r.take()));
    r.request();
    off();
    r.request();
    expect(taken).toEqual([true]);
    expect(r.take()).toBe(true);
  });
});
