import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import type { BlockCreatedWire } from "../../api/wire";
import { blockErrorKey, blockedNotice, blockName, blockUnanswered } from "./block-model";

const block = { id: "b", scope: "SENDER", value: "a@x.co", mode: "SPAM", appliedCount: 0 } as const;
const said = (existing: BlockCreatedWire["existing"]) => blockedNotice({ block, existing });

describe("blockedNotice", () => {
  it("counts mail only when it really moved", () => {
    expect(said({ status: "DONE", requested: 3, succeeded: 3 })).toEqual({ count: 3, moved: true });
    expect(said({ status: "PARTIAL", requested: 3, succeeded: 1 })).toEqual({
      count: 1,
      moved: true,
    });
    expect(said({ status: "FAILED", requested: 3, succeeded: 0 })).toEqual({
      key: "blocks.done.notMoved",
      moved: false,
    });
  });

  it("says when it is still moving, was busy, or was not asked", () => {
    expect(said({ status: "RUNNING", requested: 200, succeeded: 0 })).toMatchObject({
      key: "blocks.done.moving",
      moved: true,
    });
    expect(said({ status: "BUSY" })).toMatchObject({ key: "blocks.done.notMoved", moved: false });
    expect(said(null)).toEqual({ key: "blocks.done", moved: false });
  });
});

it("names a domain with @", () => {
  expect(blockName(block)).toBe("a@x.co");
  expect(blockName({ scope: "DOMAIN", value: "x.co" })).toBe("@x.co");
});

it("explains a refusal by the server's code, never by its English text", () => {
  const refused = (code: string | null) => new ApiError("http", 400, "m", "English", code);
  expect(blockErrorKey(refused("OWN_ADDRESS"))).toBe("blocks.error.ownAddress");
  expect(blockErrorKey(refused(null))).toBe("blocks.error.failed");
});

it("never takes a missing answer, offline or timed out, for a refusal", () => {
  expect(blockUnanswered(new ApiError("network", 0, "m", null))).toBe(true);
  expect(blockUnanswered(new ApiError("timeout", 0, "m", null))).toBe(true);
  expect(blockUnanswered(new ApiError("http", 400, "m", null, "OWN_ADDRESS"))).toBe(false);
  expect(blockUnanswered(new Error("bug"))).toBe(false);
});
