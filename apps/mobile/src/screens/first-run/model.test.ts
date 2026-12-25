import { describe, expect, it } from "vitest";
import { markOf, startsFirstRun, stepOf } from "./model";

describe("first run", () => {
  it("starts only for a user with no mail account", () => {
    expect(startsFirstRun(null, false)).toBe(true);
    expect(startsFirstRun(null, true)).toBe(false);
    expect(startsFirstRun(null, undefined)).toBe(false);
  });

  it("never starts for a user whose Google connection has to be renewed", () => {
    expect(startsFirstRun(null, false, true)).toBe(false);
    expect(startsFirstRun("started", false, true)).toBe(false);
  });

  it("resumes at the sorting step after an account was connected in the browser", () => {
    expect(startsFirstRun("started", true)).toBe(true);
    expect(stepOf(true)).toBe("sorting");
    expect(startsFirstRun("started", false)).toBe(true);
    expect(stepOf(false)).toBe("connect");
  });

  it("never comes back once done, also with no account left", () => {
    expect(startsFirstRun("done", false)).toBe(false);
    expect(startsFirstRun("done", true)).toBe(false);
  });

  it("reads anything it does not know as not started", () => {
    expect(markOf(null)).toBeNull();
    expect(markOf("later")).toBeNull();
    expect(markOf("done")).toBe("done");
  });
});
