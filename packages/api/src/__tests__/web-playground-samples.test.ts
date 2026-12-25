import { describe, expect, it } from "vitest";
import { SAMPLES } from "../../../web/src/app/playground/samples.js";

describe("playground samples", () => {
  it("has the same kinds of mail, in the same order, in every language", () => {
    const ids = SAMPLES.en.map((s) => s.id);
    expect(SAMPLES.ko.map((s) => s.id)).toEqual(ids);
    expect(SAMPLES.zh.map((s) => s.id)).toEqual(ids);
  });

  it("writes Korean and Chinese mail in that language, from made-up addresses", () => {
    for (const s of SAMPLES.ko) expect(s.subject + s.body).toMatch(/\p{Script=Hangul}/u);
    for (const s of SAMPLES.zh) {
      expect(s.subject + s.body).toMatch(/\p{Script=Han}/u);
      expect(s.subject + s.body).not.toMatch(/\p{Script=Hangul}/u);
    }
    for (const s of [...SAMPLES.ko, ...SAMPLES.zh]) {
      expect(s.from).toMatch(/<[a-z.]+@[a-z-]+\.example>$/);
    }
  });
});
