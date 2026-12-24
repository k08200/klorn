/** Web side of auto-delete (packages/web/src/lib/mail-tidy.ts): gate, labels, copy keys. */

import { describe, expect, it } from "vitest";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { mailTidyVisible, restoredKey, senderLabel } from "../../../web/src/lib/mail-tidy";

describe("auto-delete on the web", () => {
  it("shows only when /me says so", () => {
    expect(mailTidyVisible({ mailAutoTidy: true })).toBe(true);
    expect(mailTidyVisible({})).toBe(false);
    expect(mailTidyVisible(null)).toBe(false);
  });

  it("names a sender by name, else by address", () => {
    expect(senderLabel({ name: "Shop", address: "a@b.example" })).toBe("Shop");
    expect(senderLabel({ name: null, address: "a@b.example" })).toBe("a@b.example");
  });

  it("says what a restore changed, stopping first", () => {
    expect(restoredKey({ keptSender: true, stopped: true })).toBe("mailTidy.restored.stopped");
    expect(restoredKey({ keptSender: true, stopped: false })).toBe("mailTidy.restored.kept");
    expect(restoredKey({ keptSender: false, stopped: false })).toBe("mailTidy.restored");
  });

  it("the question says that it starts with the next mail, in every language", () => {
    expect(en["mailTidy.ask.body"]).toContain("next mail");
    expect(ko["mailTidy.ask.body"]).toContain("다음 메일부터");
    expect(zh["mailTidy.ask.body"]).toContain("下一封");
  });
});
