import { describe, expect, it } from "vitest";
import { cachedTextLanguage, isInLanguage } from "../mail/brief-language.js";

describe("the language of a cached brief (#2116)", () => {
  it("trusts the stored language over the text", () => {
    expect(cachedTextLanguage("en", "Mina (김미나) is waiting")).toBe("en");
  });

  it("reads rows from before the column by script", () => {
    expect(cachedTextLanguage(null, "They are chasing the redline")).toBe("en");
    expect(cachedTextLanguage(null, "수정본을 재촉하고 있습니다")).toBe("ko");
    expect(cachedTextLanguage(null, "對方在催促修訂稿")).toBe("zh");
    // Korean text can hold Han characters.
    expect(cachedTextLanguage(undefined, "金 대표가 회신을 기다립니다")).toBe("ko");
  });

  it("an empty text has nothing to rewrite", () => {
    expect(isInLanguage({ language: "en" }, " ", "ko")).toBe(true);
    expect(isInLanguage({ language: "en" }, "waiting", "ko")).toBe(false);
  });
});
