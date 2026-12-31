/** The last day the model works out, held against the mail's own words (mail/stated-day.ts). */

import { describe, expect, it } from "vitest";
import { statedDay } from "../mail/stated-day.js";

/** A Tuesday. */
const FROM = "2027-01-12";
const day = (until: string, named: unknown, mail = `One free ticket. ${until}.`) =>
  statedDay({ until, day: named }, mail, FROM);

describe("a day the words allow", () => {
  it.each([
    ["Valid till: 15-02-2027", "2027-02-15"],
    ["EXP=20270630", "2027-06-30"],
    ["有效期至：2027/2/14 23:59", "2027-02-14"],
    ["1/24(일) 23:59", "2027-01-24"],
    ["民國 116 年 12 月 31 日", "2027-12-31"],
    ["展期最後一天 4/18", "2027-04-18"],
    ["when the event ends this Sunday", "2027-01-17"],
    ["close of business Sunday", "2027-01-17"],
    ["until your birthday month is over", "2027-01-31"],
    ["생일이 든 달이 끝나는 날까지", "2027-01-31"],
    ["the last day of March", "2027-03-31"],
    ["the last Sunday of March", "2027-03-28"],
    ["用到你生日那個月的最後一天", "2027-01-31"],
    ["by the 26th", "2027-01-26"],
    ["for ten weeks", "2027-03-23"],
    ["the rest of 2027 up to 31 December", "2027-12-31"],
  ])("%s", (until, named) => {
    expect(day(until, named)).toBe(named);
  });

  it("is also one that stands in the words before", () => {
    const mail = "The show ends on 7 March, and your pass is good until that day.";
    expect(day("good until that day", "2027-03-07", mail)).toBe("2027-03-07");
    expect(day("good until that day", "2027-03-08", mail)).toBeNull();
  });

  it("may be worded a little differently when a line of the mail names it", () => {
    const mail = "Book by    | 12 March 2027";
    expect(day("Book it by 12 March 2027", "2027-03-12", mail)).toBe("2027-03-12");
    expect(day("Book it by 13 March 2027", "2027-03-13", mail)).toBeNull();
  });
});

describe("a day the words do not allow", () => {
  it.each([
    ["until 28 February 2027", "2027-03-28"],
    ["until 28 February 2027", "2028-02-28"],
    ["Valid till: 15-02-2027", "2027-02-16"],
    ["1/3/27", "2027-03-01"],
    ["1/3/27", "2027-01-03"],
    ["3/2까지", "2027-02-03"],
    ["3월 5일까지", "2027-03-31"],
    ["this Sunday", "2027-01-18"],
    ["Sunday 14 March", "2027-03-28"],
    ["this Sunday", "2027-03-07"],
    ["open until 9 pm", "2027-01-31"],
    ["as long as stocks last", "2027-04-15"],
    ["whenever you like", "2030-12-31"],
    ["any time in summer", "2027-02-30"],
    ["any time in summer", "soon"],
    ["any time in summer", 20270630],
  ])("%s is not %s", (until, named) => {
    expect(day(until, named)).toBeNull();
  });

  it("is dropped where the rules read another in the same words", () => {
    expect(day("until 28 February 2027", null)).toBe("2027-02-28");
    // A length of time is counted by the rules.
    expect(day("within 30 days", "2027-02-12")).toBe("2027-02-11");
  });

  it("is none without words, or with words that are not in the mail", () => {
    expect(statedDay({ until: null, day: "2027-02-28" }, "28 February 2027", FROM)).toBeNull();
    expect(day("until Easter", "2027-03-28", "One free ticket.")).toBeNull();
  });
});
