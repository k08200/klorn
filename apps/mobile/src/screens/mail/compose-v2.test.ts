import { describe, expect, it } from "vitest";
import { composerDirty } from "./compose";
import { dedupeExtra, parseOptionalRecipients, replyAllOthers, sendPayloadHash } from "./model";
import { currentToken, withPicked } from "./recipient-input";

const base = { to: "seoyeon@x.example", subject: "Re: 계약서", body: "확인했습니다." };

describe("send receipt hash with Cc / Bcc", () => {
  // Pinned from the server's sendEmailPayloadHash (packages/api judge/attention-floor.ts).
  it("matches the server's value for a send with Cc and Bcc", async () => {
    expect(
      await sendPayloadHash({
        ...base,
        cc: ["Kim@X.example", "mark@y.example", "kim@x.example"],
        bcc: ["boss@z.example"],
      }),
    ).toBe("42d09b1809935bd5f66f345ff0510b5f26510d055cae84c6b008228b76495a63");
  });

  it("hashes empty lists exactly as a one-recipient (v1) send", async () => {
    const v1 = "fcc9ca05925069e3c762a1ae6eb03ee475acd632572c1f76556f8b88d784717c";
    expect(await sendPayloadHash(base)).toBe(v1);
    expect(await sendPayloadHash({ ...base, cc: [], bcc: [] })).toBe(v1);
  });

  it("changes when a recipient moves from Cc to Bcc", async () => {
    const a = await sendPayloadHash({ ...base, cc: ["a@x.example"] });
    const b = await sendPayloadHash({ ...base, bcc: ["a@x.example"] });
    expect(a).not.toBe(b);
  });
});

describe("dedupeExtra", () => {
  it("drops blanks and duplicates of To and of each other, Cc first", () => {
    expect(
      dedupeExtra(
        " Seoyeon@X.example",
        ["seoyeon@x.example", " a@x.example", "", "A@x.example"],
        ["a@x.example", "b@x.example"],
      ),
    ).toEqual({ cc: ["a@x.example"], bcc: ["b@x.example"] });
  });
});

describe("parseOptionalRecipients", () => {
  it("treats an empty field as no recipients and a bad entry as invalid", () => {
    expect(parseOptionalRecipients("  ")).toEqual([]);
    expect(parseOptionalRecipients("a@x.example, b@y.example")).toEqual([
      "a@x.example",
      "b@y.example",
    ]);
    expect(parseOptionalRecipients("a@x.example, nope")).toBeNull();
  });
});

describe("replyAllOthers", () => {
  it("collects To and Cc minus the sender and the user's own inboxes", () => {
    expect(
      replyAllOthers(
        {
          from: "Seoyeon <seoyeon@x.example>",
          to: 'Jisu <JISU@hanbit.example>, "Mark, P." <mark@y.example>',
          cc: "kim@x.example, seoyeon@x.example, Mark@y.example",
        },
        ["jisu@hanbit.example", null],
      ),
    ).toEqual(["mark@y.example", "kim@x.example"]);
  });

  it("is empty for a mail sent only to the user", () => {
    expect(replyAllOthers({ from: "a@x.example", to: "me@x.example" }, ["me@x.example"])).toEqual(
      [],
    );
  });
});

describe("recipient field token", () => {
  it("finds the address being typed after the last separator", () => {
    expect(currentToken("a@x.example, se")).toEqual({ head: "a@x.example,", token: "se" });
    expect(currentToken("kim")).toEqual({ head: "", token: "kim" });
  });

  it("replaces the token with the picked address, ready for the next", () => {
    expect(withPicked("a@x.example, se", "seoyeon@x.example")).toBe(
      "a@x.example, seoyeon@x.example, ",
    );
    expect(withPicked("ki", "kim@x.example")).toBe("kim@x.example, ");
  });
});

describe("composerDirty with Cc / Bcc", () => {
  it("counts a Cc-only change as an edit", () => {
    const initial = { to: "a@x.example", subject: "s", body: "b" };
    expect(composerDirty(initial, { ...initial, cc: "c@x.example" })).toBe(true);
    expect(composerDirty(initial, { ...initial, cc: "  " })).toBe(false);
  });
});
