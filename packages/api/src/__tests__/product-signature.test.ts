import { describe, expect, it } from "vitest";
import { withoutProductSignature } from "../mail/product-signature.js";

const cut = (text: string, ...said: string[]) => withoutProductSignature(text, said);

describe("withoutProductSignature", () => {
  it.each([
    ["Hi Ben,\n\nIt is coming.\n\nThanks,\nKlorn", "Hi Ben,\n\nIt is coming.\n\nThanks,"],
    ["It is coming.\n\n— The Klorn team\n", "It is coming."],
    ["It is coming.\n\nBest regards, Klorn", "It is coming.\n\nBest regards,"],
    ["곧 보내 드리겠습니다.\n\n감사합니다.\nKlorn 드림", "곧 보내 드리겠습니다.\n\n감사합니다."],
    ["我会尽快发给您。\n\n谢谢，\nKlorn 敬上", "我会尽快发给您。\n\n谢谢，"],
  ])("takes the last line off: %j", (text, want) => {
    expect(cut(text, "Ben <ben@example.com>", "Quote?")).toBe(want);
  });

  it.each([
    "Thanks,\nMaya",
    "I use Klorn.",
    "Hi,\nI answer my mail with Klorn.",
    "Hi,\nYes, I use Klorn.",
    "Klorn\nis the tool I use.",
    "",
  ])("leaves everything else as it is: %j", (text) => {
    expect(cut(text, "Quote?")).toBe(text);
  });

  it("keeps the name where the user or the mail says it", () => {
    const text = "It is coming.\n\nThanks,\nKlorn";
    expect(cut(text, "Hi Klorn team, any news?")).toBe(text);
    expect(cut(text, "", "Sign as Klorn support")).toBe(text);
  });

  it("does not hang on a long line", () => {
    const text = `Hi,\n${"- ".repeat(50_000)}x`;
    const start = Date.now();
    expect(cut(text)).toBe(text);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
