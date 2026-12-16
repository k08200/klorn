import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { forwardPayloadHash, forwardSubject, sendFailure } from "./model";

describe("forward receipt hash", () => {
  // Pinned from the server's forwardExternalPayloadHash (packages/api judge/attention-floor.ts).
  it("matches the server's value with a note, Cc and Bcc", async () => {
    expect(
      await forwardPayloadHash({
        gmailId: "g-email-att-push-1",
        to: "Haeun@Hanbit.example",
        note: "확인 부탁드려요.",
        cc: ["b@x.example", "A@x.example"],
        bcc: ["c@x.example"],
      }),
    ).toBe("300333885ba8a024b53c2cb103b24d2ff27d0614647fc4c6cfc6a946bf481e15");
  });

  it("matches the server's value for a bare forward (a blank note counts as none)", async () => {
    const bare = "075452e153dce325617ff44d641bb74c11bd174c17de5990381736f21580861b";
    expect(
      await forwardPayloadHash({
        gmailId: "g-email-att-push-1",
        to: "haeun@hanbit.example",
        note: "",
      }),
    ).toBe(bare);
    expect(
      await forwardPayloadHash({
        gmailId: "g-email-att-push-1",
        to: "haeun@hanbit.example",
        note: "  ",
        cc: [],
      }),
    ).toBe(bare);
  });
});

describe("forwardSubject", () => {
  it("prefixes Fwd: once", () => {
    expect(forwardSubject("계약서")).toBe("Fwd: 계약서");
    expect(forwardSubject("FW: 계약서")).toBe("FW: 계약서");
  });
});

describe("forward failures", () => {
  it("says the content changed on a 409 and names an account that cannot send on a 501", () => {
    const failure = (status: number) =>
      sendFailure(new ApiError("http", status, `HTTP ${status}`, null), {
        kind: "forward",
        accountId: null,
      });
    expect(failure(409)).toEqual({ unknown: false, message: "mail.forward.changed" });
    expect(failure(501)).toEqual({ unknown: false, message: "reader.send.unsupportedAccount" });
    expect(failure(502)).toEqual({ unknown: true, message: "reader.send.unknown" });
  });
});
