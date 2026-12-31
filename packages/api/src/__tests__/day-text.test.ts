import { describe, expect, it } from "vitest";
import { lastDayIn, onlyDayIn } from "../mail/day-text.js";
import { simplified } from "../mail/han-text.js";

/** A Wednesday. */
const FROM = "2027-01-13";
const read = (text: string) => lastDayIn(simplified(text), FROM);

describe("the last day a mail names", () => {
  it.each([
    ["until 28 February 2027", "2027-02-28"],
    ["it's yours until the end of March", "2027-03-31"],
    ["by the end of the month", "2027-01-31"],
    ["any stay completed by 03/31/27", "2027-03-31"],
    ["good for a year", "2028-01-13"],
    ["within three weeks", "2027-02-03"],
    ["2월 말일까지", "2027-02-28"],
    ["올해 6월 말일까지", "2027-06-30"],
    ["이번 달 말까지", "2027-01-31"],
    ["27. 03. 15까지 받습니다", "2027-03-15"],
    ["사용기간 ~2/20(토)", "2027-02-20"],
    ["이번 주 일요일까지", "2027-01-17"],
    ["다음 주 금요일까지", "2027-01-22"],
    ["받으신 날부터 3주 안에", "2027-02-03"],
    ["오늘부터 60일입니다", "2027-03-14"],
    ["90일이 지나면 사라지니", "2027-04-13"],
    ["3月底之前", "2027-03-31"],
    ["二月底前入場", "2027-02-28"],
    ["这个月月底之前", "2027-01-31"],
    ["本月31日前", "2027-01-31"],
    ["四月三十號前", "2027-04-30"],
    ["下週日1/24為止", "2027-01-24"],
    ["自发出之日起一年内有效", "2028-01-13"],
    ["請在三週內完成登記", "2027-02-03"],
    ["the end of December 2026", "2026-12-31"],
    ["6월까지 쓰실 수 있어요", "2027-06-30"],
    ["이번 달 안에", "2027-01-31"],
    ["请于 7 月底以前用完", "2027-07-31"],
    ["valid for one year", "2028-01-13"],
    // The day it is cleared is not the last one.
    ["月底前花掉就好，2月1号系统会自动清零", "2027-01-31"],
  ])("%s", (text, day) => {
    expect(read(text)).toBe(day);
  });

  it.each([
    "until 2/5/2027",
    "until 02/05/27",
    "until next Friday",
    "3월 말씀드린 대로",
    "결제일은 매월 30일입니다",
    "이번 주 월요일까지",
    "底薪三千",
    "ratio 3/4 of the price",
    "Biscuit (cat, 9 years)",
    "23년 동안 고마웠습니다",
    "这五天表现很好",
    "第三天",
    "version 3.11.12",
  ])("is not guessed from: %s", (text) => {
    expect(read(text)).toBeNull();
  });
  it("is the only one when no other is named", () => {
    expect(onlyDayIn("on 7 March", FROM)).toBe("2027-03-07");
    expect(onlyDayIn("on 7 March or 8 March", FROM)).toBeNull();
    expect(onlyDayIn("within 30 days", FROM)).toBeNull();
  });
});
