import { expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { looksLikeEmail, teamErrorKey } from "./team-model";

const http = (status: number, code: string | null = null) =>
  teamErrorKey(new ApiError("http", status, "", null, code));

it("names a refusal the server explained", () => {
  expect(http(409, "ALREADY_MEMBER")).toBe("team.error.alreadyMember");
  expect(http(429)).toBe("team.error.tooMany");
  expect(http(400, "SOMETHING_NEW")).toBe("team.error.failed");
  // A 502 that is certain: no email went out and the invite was taken back.
  expect(http(502, "INVITE_EMAIL_FAILED")).toBe("team.error.emailFailed");
});

it("says unknown without an answer", () => {
  expect(http(502)).toBe("team.error.unknown");
  expect(teamErrorKey(new ApiError("timeout", 0, "", null))).toBe("team.error.unknown");
  expect(teamErrorKey(new TypeError("x"))).toBe("team.error.unknown");
});

it("checks the address before asking", () => {
  expect(looksLikeEmail("a@acme.com")).toBe(true);
  for (const bad of ["", "acme.com", "a@b", "a b@acme.com"])
    expect(looksLikeEmail(bad)).toBe(false);
});
