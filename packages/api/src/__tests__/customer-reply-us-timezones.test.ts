import { describe, expect, it } from "vitest";
import { customerReplyDeadline } from "../mail/customer-reply-deadline.js";

// The viewer sits in an unrelated zone so the result cannot come from it.
const VIEWER = "Asia/Seoul";
const winter = new Date("2026-12-07T17:00:00Z");
const summer = new Date("2026-07-15T17:00:00Z");
const quoteModes = [
  ["omitted", undefined],
  ["false", false],
  ["true", true],
] as const;

describe("customer reply deadlines in US time zones", () => {
  it.each(
    quoteModes,
  )("reads ET, CT, MT and PT in their own DST-aware zones with quoteOnly %s", (_mode, quoteOnly) => {
    const cases = [
      ["ET", "2026-12-07T22:00:00.000Z", "2026-07-15T21:00:00.000Z"],
      ["CT", "2026-12-07T23:00:00.000Z", "2026-07-15T22:00:00.000Z"],
      ["MT", "2026-12-08T00:00:00.000Z", "2026-07-15T23:00:00.000Z"],
      ["PT", "2026-12-08T01:00:00.000Z", "2026-07-16T00:00:00.000Z"],
    ] as const;
    for (const [code, winterDue, summerDue] of cases) {
      const text = `Could you send your quote for the storefront signs by 5pm today ${code}?`;
      expect(customerReplyDeadline(text, winter, VIEWER, quoteOnly)).toEqual({
        reason: `Could you send your quote for the storefront signs by 5pm today ${code}`,
        deadline: `5pm today ${code}`,
        dueAt: new Date(winterDue),
        quote: true,
      });
      expect(customerReplyDeadline(text, summer, VIEWER, quoteOnly)).toMatchObject({
        deadline: `5pm today ${code}`,
        dueAt: new Date(summerDue),
        quote: true,
      });
    }
  });

  it("reads an explicit date in the written zone's calendar around midnight", () => {
    // 11:30pm PST on Dec 8 is already Dec 9 in UTC and in Seoul.
    expect(
      customerReplyDeadline(
        "Please send your quote by December 8 2026 at 11:30pm PT.",
        winter,
        VIEWER,
      ),
    ).toMatchObject({
      deadline: "December 8 2026 at 11:30pm PT",
      dueAt: new Date("2026-12-09T07:30:00.000Z"),
      quote: true,
    });
    // 1:15am CST on Dec 8 is 07:15Z on Dec 8 (the shared parser treats 12:15am as ambiguous).
    expect(
      customerReplyDeadline(
        "Please send your quote by December 8 2026 at 1:15am CT.",
        winter,
        VIEWER,
      ),
    ).toMatchObject({
      deadline: "December 8 2026 at 1:15am CT",
      dueAt: new Date("2026-12-08T07:15:00.000Z"),
      quote: true,
    });
  });

  it.each(
    quoteModes,
  )("rejects a non-ET clock time in a DST gap or fold with quoteOnly %s", (_mode, quoteOnly) => {
    // 2:30am does not exist on Mar 14 2027 in Chicago.
    expect(
      customerReplyDeadline(
        "Please send your quote by March 14 2027 at 2:30am CT.",
        new Date("2027-03-13T17:00:00Z"),
        VIEWER,
        quoteOnly,
      ),
    ).toBeNull();
    // 1:30am happens twice on Nov 7 2027 in Los Angeles.
    expect(
      customerReplyDeadline(
        "Please send your quote by November 7 2027 at 1:30am PT.",
        new Date("2027-11-06T17:00:00Z"),
        VIEWER,
        quoteOnly,
      ),
    ).toBeNull();
    // The first real hour after the Chicago gap still reads (3:30am CDT is 08:30Z).
    expect(
      customerReplyDeadline(
        "Please send your quote by March 14 2027 at 3:30am CT.",
        new Date("2027-03-13T17:00:00Z"),
        VIEWER,
        quoteOnly,
      ),
    ).toMatchObject({
      deadline: "March 14 2027 at 3:30am CT",
      dueAt: new Date("2027-03-14T08:30:00.000Z"),
      quote: true,
    });
  });

  it.each(
    quoteModes,
  )("refuses a second zone, lowercase codes and unsupported abbreviations with quoteOnly %s", (_mode, quoteOnly) => {
    for (const text of [
      "Please send your quote by 5pm today PT ET.",
      "Please send your quote by 5pm today PT / ET.",
      "Please send your quote by 5pm today PT (CT).",
      "Please send your quote by 5pm today PT or MT.",
      "Please send your quote by 5pm today PT - EST.",
      "Please send your quote by 5pm today PT Pacific time.",
      "Please send your quote by 5pm today pt.",
      "Please send your quote by 5pm today ct.",
      "Please send your quote by 5pm today PST.",
      "Please send your quote by 5pm today CDT.",
      "Please send your quote by 5pm MT today.",
    ]) {
      expect(customerReplyDeadline(text, winter, VIEWER, quoteOnly)).toBeNull();
    }
  });

  it.each(
    quoteModes,
  )("refuses a comma-joined zone, a hyphenated code and an alternative deadline with quoteOnly %s", (_mode, quoteOnly) => {
    for (const text of [
      "Please send your quote by 5pm today PT, ET.",
      "Please send your quote by 5pm today CT, EST.",
      "Please send your quote by 5pm today PT-BR.",
      "Please send your quote by 5pm today MT-2.",
      "Please send your quote by 5pm PT or tomorrow.",
      "Please send your quote by 5pm PT and tomorrow.",
      "Please send your quote by 5pm PT or by tomorrow.",
      "Please send your quote by 5pm today PT to Friday.",
      "Please send your quote by 5pm today CT through Friday.",
      "Please send your quote by 5pm today MT until tomorrow.",
      "Please send your quote by 5pm today PT - tomorrow.",
      "Please send your quote by 5pm today ET or tomorrow.",
    ]) {
      expect(customerReplyDeadline(text, winter, VIEWER, quoteOnly)).toBeNull();
    }
  });

  it.each(
    quoteModes,
  )("still reads a zone followed by an ordinary comma with quoteOnly %s", (_mode, quoteOnly) => {
    expect(
      customerReplyDeadline(
        "Please send your quote by 5pm today PT, thanks.",
        winter,
        VIEWER,
        quoteOnly,
      ),
    ).toMatchObject({
      deadline: "5pm today PT",
      dueAt: new Date("2026-12-08T01:00:00.000Z"),
      quote: true,
    });
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
  ] as const)("reads only ET on a generic reply request with quoteOnly %s", (_mode, quoteOnly) => {
    expect(
      customerReplyDeadline("Please reply by 5pm today ET.", winter, VIEWER, quoteOnly),
    ).toMatchObject({
      deadline: "5pm today ET",
      dueAt: new Date("2026-12-07T22:00:00.000Z"),
      quote: false,
    });
    for (const code of ["PT", "CT", "MT"]) {
      expect(
        customerReplyDeadline(`Please reply by 5pm today ${code}.`, winter, VIEWER, quoteOnly),
      ).toBeNull();
    }
  });

  it("leaves a generic reply request out when only quotes are tracked", () => {
    for (const code of ["ET", "PT", "CT", "MT"]) {
      expect(
        customerReplyDeadline(`Please reply by 5pm today ${code}.`, winter, VIEWER, true),
      ).toBeNull();
    }
  });

  it.each(
    quoteModes,
  )("keeps reading a deadline without a zone in the viewer's zone with quoteOnly %s", (_mode, quoteOnly) => {
    expect(
      customerReplyDeadline(
        "Could you send your quote for the storefront signs by 5pm today?",
        winter,
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toEqual({
      reason: "Could you send your quote for the storefront signs by 5pm today",
      deadline: "5pm today",
      dueAt: new Date("2026-12-08T01:00:00.000Z"),
      quote: true,
    });
  });
});
