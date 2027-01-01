/** What only the owner knows stays an open field in a prepared reply, and never goes out. */
import { describe, expect, it } from "vitest";
import { filledReply, hasOpenField, replyParts } from "../../../web/src/lib/open-fields";

const names = (reply: string) =>
  replyParts(reply).flatMap((part) => (part.kind === "field" ? [part.name] : []));

describe("open fields", () => {
  it("are named by the words in front of them, in each language", () => {
    expect(names("Hello,\nQuantity: ___\nThanks")).toEqual(["Quantity"]);
    expect(names("안녕하세요.\n수량은 ___개이고, 받는 날은 ___입니다.")).toEqual([
      "수량은",
      "받는 날은",
    ]);
    expect(names("您好。数量:___")).toEqual(["数量"]);
    expect(names("___ is fine.")).toEqual([""]);
  });

  it("keep every letter around them, filled or not", () => {
    const reply = "___ on ___, please.\n\nYongsu";
    expect(filledReply(reply, [])).toBe(reply);
    expect(filledReply(reply, ["Two boxes", " Friday "])).toBe(
      "Two boxes on Friday, please.\n\nYongsu",
    );
    expect(filledReply("No field.", ["x"])).toBe("No field.");
  });

  it("hold the mail back until the last one is filled, blanks do not count", () => {
    const reply = "On ___ at ___.";
    expect(hasOpenField(reply)).toBe(true);
    expect(hasOpenField(filledReply(reply, ["Friday"]))).toBe(true);
    expect(hasOpenField(filledReply(reply, ["Friday", "   "]))).toBe(true);
    expect(hasOpenField(filledReply(reply, ["Friday", "6 PM"]))).toBe(false);
  });

  it("are three lines exactly: a rule above a signature is none", () => {
    for (const text of ["____", "__", "__________\nAnna", "a_b"]) {
      expect(hasOpenField(text)).toBe(false);
    }
  });
});
