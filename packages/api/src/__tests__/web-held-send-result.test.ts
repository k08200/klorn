import { describe, expect, it, vi } from "vitest";
import {
  heldSendResult,
  RESULT_WAITS_MS,
} from "../../../web/src/components/mail/held-send-result.js";

const now = async () => {};
const reads = (...answers: Array<[string, string?] | Error>) => {
  const read = vi.fn(async () => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return { status: next?.[0], errorCode: next?.[1] ?? null } as never;
  });
  return read;
};

describe("what a held send's toast says once the countdown ends", () => {
  it.each([
    ["sent", reads(["HELD"], ["SENDING"], ["SENT"]), "sent"],
    ["refused by the provider", reads(["SENDING"], ["FAILED", "REFUSED"]), "failed"],
    ["nobody knows", reads(["FAILED", "OUTCOME_UNKNOWN"]), "unknown"],
    ["cancelled elsewhere", reads(["CANCELLED"]), null],
    ["signed out meanwhile", reads(new Error("API 401: {}")), null],
    ["the row is gone", reads(new Error("API 404: {}")), "unknown"],
    ["a blip, then sent", reads(new Error("network down"), ["SENT"]), "sent"],
  ])("%s", async (_name, read, expected) => {
    expect(await heldSendResult(read, now)).toBe(expected);
  });

  it("never says sent when no answer comes, and stops asking", async () => {
    const read = reads(["SENDING"]);
    expect(await heldSendResult(read, now)).toBe("unknown");
    expect(read).toHaveBeenCalledTimes(RESULT_WAITS_MS.length);
  });
});
