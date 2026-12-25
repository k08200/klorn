import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { exportFileName, passwordFailure, passwordProblem } from "./profile-model";

const ok = { has: true, current: "old", next: "longenough", again: "longenough" };

describe("passwordProblem", () => {
  it("asks for the current password only when there is one", () => {
    expect(passwordProblem(ok)).toBeNull();
    expect(passwordProblem({ ...ok, current: "" })).toBe("profile.password.error.currentEmpty");
    expect(passwordProblem({ ...ok, has: false, current: "" })).toBeNull();
  });
  it("refuses a short, blank or mistyped new one", () => {
    expect(passwordProblem({ ...ok, next: "short", again: "short" })).toBe(
      "register.error.password",
    );
    expect(passwordProblem({ ...ok, next: " ".repeat(9), again: " ".repeat(9) })).toBe(
      "register.error.password",
    );
    expect(passwordProblem({ ...ok, again: "longenougH" })).toBe("profile.password.error.mismatch");
  });
});

describe("passwordFailure", () => {
  it("tells a wrong password from an ended session and from no answer", () => {
    const wrong = new ApiError("unauthorized", 401, "", "Current password is incorrect");
    expect(passwordFailure(wrong)).toBe("profile.password.error.current");
    expect(passwordFailure(new ApiError("unauthorized", 401, "", "Invalid token"))).toBe("ended");
    expect(passwordFailure(new ApiError("timeout", 0, "", null))).toBe("unknown");
    expect(passwordFailure(new ApiError("http", 429, "", null))).toBe(
      "profile.password.error.tooMany",
    );
    expect(passwordFailure(new ApiError("http", 409, "", null))).toBe(
      "profile.password.error.failed",
    );
  });
});

it("names the export by its day", () => {
  expect(exportFileName(new Date("2026-12-25T05:00:00Z"))).toBe("klorn-export-2026-12-25.json");
});
