import { describe, expect, it } from "vitest";
import { failureReason, StrictReadError } from "../pim/busy-strict/types.js";

describe("failureReason", () => {
  it.each([
    ["a 401", { response: { status: 401 }, message: "Unauthorized" }, "auth"],
    [
      "a 403 whose message says unauthorized",
      { response: { status: 403 }, message: "unauthorized_client" },
      "forbidden",
    ],
    [
      "a 403 rate limit",
      {
        response: { status: 403, data: { error: { errors: [{ reason: "rateLimitExceeded" }] } } },
        message: "Rate Limit Exceeded",
      },
      "error",
    ],
    [
      "a 403 whose error body is null",
      { response: { status: 403, data: { error: null } }, message: "Forbidden" },
      "forbidden",
    ],
    [
      "a 403 whose errors is not a list",
      { response: { status: 403, data: { error: { errors: "x" } } }, message: "Forbidden" },
      "forbidden",
    ],
    // Microsoft Graph errors carry the status on the error itself (GraphRequestError).
    ["a Graph 401", { status: 401, message: "Microsoft Graph request failed: http 401" }, "auth"],
    [
      "a Graph 403",
      { status: 403, message: "Microsoft Graph request failed: http 403 ErrorAccessDenied" },
      "forbidden",
    ],
    [
      "a Graph 429 throttle",
      { status: 429, message: "Microsoft Graph request failed: http 429" },
      "error",
    ],
    [
      "a Graph 404",
      { status: 404, message: "Microsoft Graph request failed: http 404 ErrorItemNotFound" },
      "error",
    ],
    [
      "a Microsoft refresh refused as invalid_grant",
      { code: "invalid_grant", message: "invalid_grant: Microsoft token refresh failed" },
      "auth",
    ],
    ["a status that is not a number", { status: "401", message: "odd" }, "error"],
    [
      "a 403 whose errors holds a null entry",
      {
        response: {
          status: 403,
          data: { error: { errors: [null, { reason: "quotaExceeded" }] } },
        },
        message: "Quota",
      },
      "error",
    ],
    [
      "an error whose message cannot become a string",
      {
        message: {
          toString() {
            throw new Error("no");
          },
        },
      },
      "error",
    ],
    ["a 429", { response: { status: 429 }, message: "Too Many Requests" }, "error"],
    [
      "a 500 whose message mentions a timeout",
      { response: { status: 500 }, message: "backend timeout" },
      "error",
    ],
    [
      "a 400 refresh failure (invalid_grant in the body)",
      {
        response: { status: 400, data: { error: "invalid_grant" } },
        message: "Request failed with status code 400",
      },
      "auth",
    ],
    [
      "a 400 refresh failure (invalid_grant in the message)",
      { response: { status: 400 }, message: "invalid_grant" },
      "auth",
    ],
    ["a 400 for anything else", { response: { status: 400 }, message: "Bad Request" }, "error"],
    ["invalid_grant without a status", { message: "invalid_grant" }, "auth"],
    ["a gaxios timeout", { code: "ETIMEDOUT", message: "timeout of 10000ms exceeded" }, "timeout"],
    ["an abort", { name: "AbortError", message: "aborted" }, "timeout"],
    ["anything else", new Error("socket hang up"), "error"],
  ])("reads %s as %s", (_label, error, reason) => {
    expect(failureReason(error)).toBe(reason);
  });

  it("keeps a reason the reader named itself", () => {
    expect(failureReason(new StrictReadError("too-large"))).toBe("too-large");
  });
});
