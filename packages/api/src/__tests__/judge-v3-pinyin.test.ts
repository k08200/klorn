/** The dictionary-free pinyin reading (judge/v3/pinyin.ts), against known readings. */
import { describe, expect, it } from "vitest";
import { pinyinOf } from "../judge/v3/pinyin.js";

const read = (s: string) => [...s].map(pinyinOf).join(" ");

describe("pinyinOf", () => {
  it.each([
    ["王李张刘陈杨赵黄周吴", "wang li zhang liu chen yang zhao huang zhou wu"],
    ["徐孙胡朱高林何郭马罗", "xu sun hu zhu gao lin he guo ma luo"],
    ["伟芳娜敏静丽强磊军洋", "wei fang na min jing li qiang lei jun yang"],
    ["張偉劉陳楊趙黃", "zhang wei liu chen yang zhao huang"],
    ["服务", "fu wu"],
    ["阿二鹿", "a er lu"],
  ])("%s", (chars, expected) => {
    expect(read(chars)).toBe(expected);
  });

  it("is null for anything else", () => {
    expect([pinyinOf("a"), pinyinOf("민"), pinyinOf("1"), pinyinOf("")]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});
