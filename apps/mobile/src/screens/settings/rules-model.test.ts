import { expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { isBlocked, parseTarget, refusedKey, ruleUnanswered } from "./rules-model";

it("reads one address or a whole domain, and nothing looser", () => {
  expect(parseTarget(" Name@Acme.com ")).toEqual({ scope: "sender", value: "name@acme.com" });
  expect(parseTarget("acme.com")).toEqual({ scope: "domain", value: "acme.com" });
  expect(parseTarget("@acme.com")).toEqual({ scope: "domain", value: "acme.com" });
  for (const bad of ["", "acme", "a@b", "a b@acme.com", "a@b@acme.com", `${"a".repeat(255)}.com`]) {
    expect(parseTarget(bad)).toBeNull();
  }
});

it("matches a block by its exact address or domain", () => {
  const block = { id: "b", value: "acme.com", mode: "SPAM", appliedCount: 0 } as const;
  expect(isBlocked([{ ...block, scope: "DOMAIN" }], { scope: "domain", value: "acme.com" })).toBe(
    true,
  );
  expect(isBlocked([{ ...block, scope: "SENDER" }], { scope: "domain", value: "acme.com" })).toBe(
    false,
  );
});

it("says why nothing was saved", () => {
  const target = { scope: "domain", value: "gmail.com" } as const;
  const pin = { ...target, tier: "INFO" } as const;
  expect(refusedKey({ applied: [], rejected: [{ pin, reason: "x" }] }, target)).toBe(
    "rules.error.public",
  );
  expect(refusedKey({ applied: [{ ...pin, id: "1" }], rejected: [] }, target)).toBeNull();
});

it("claims that nothing changed only when the server refused", () => {
  const http = (status: number) => ruleUnanswered(new ApiError("http", status, "", null));
  expect(http(400)).toBe(false);
  expect(http(502)).toBe(true);
  expect(ruleUnanswered(new ApiError("timeout", 0, "", null))).toBe(true);
  expect(ruleUnanswered(new TypeError("x"))).toBe(true);
});
