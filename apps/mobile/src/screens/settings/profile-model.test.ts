import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { passwordFailure, passwordField, passwordProblem } from "./profile-model";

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

it("points an error at its field, or at none", () => {
  expect(passwordField("profile.password.error.current")).toBe("current");
  expect(passwordField("profile.password.error.currentEmpty")).toBe("current");
  expect(passwordField("register.error.password")).toBe("next");
  expect(passwordField("profile.password.error.mismatch")).toBe("again");
  expect(passwordField("profile.unknown")).toBeNull();
  expect(passwordField(null)).toBeNull();
});
