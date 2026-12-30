/**
 * The changed line of a mail's file (founder design v10, picture 2): the file's
 * own words around the new value, and the old value only when an earlier file of
 * the same conversation really had it in that line.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => {
  const prisma = { emailAttachment: { findMany } };
  return { prisma, db: prisma };
});

import { changedClauseFor, clauseWith, hadBefore } from "../mail/changed-clause.js";

const NEW = "용역 계약서\n3조 대금 지급\n물품을 받은 날부터 45일 안에 대금을 지급한다.\n4조 기타";
const OLD = "용역 계약서\n3조 대금 지급\n물품을  받은 날부터 30일 안에 대금을 지급한다.";
const mail = { id: "e-1", threadId: "t-1", receivedAt: new Date("2026-12-23T00:42:00Z") };
const change = { from: "30일", to: "45일" };

describe("clauseWith and hadBefore", () => {
  it("splits the line at the value and takes the short line above as its heading", () => {
    expect(clauseWith(NEW, "45일")).toEqual({
      heading: "3조 대금 지급",
      before: "물품을 받은 날부터 ",
      after: " 안에 대금을 지급한다.",
    });
  });

  it("finds a value only as a whole", () => {
    expect(clauseWith("145일 안에", "45일")).toBeNull();
    expect(clauseWith("a rate of 2.5% a year", "5%")).toBeNull();
    expect(clauseWith("total 450", "45")).toBeNull();
    expect(clauseWith("within 45.", "45")).toMatchObject({ before: "within ", after: "." });
  });

  it("is the same clause only when the words around the value are the same", () => {
    const clause = clauseWith(NEW, "45일");
    expect(clause && hadBefore(OLD, clause, "30일")).toBe(true);
    expect(clause && hadBefore("검수 뒤 30일 안에 대금을 지급한다.", clause, "30일")).toBe(false);
  });
});

describe("changedClauseFor", () => {
  beforeEach(() => {
    findMany.mockReset();
  });
  const files = (own: string | null, earlier: string[]) =>
    findMany.mockImplementation(async ({ where }: { where: { emailId?: string } }) =>
      where.emailId
        ? own === null
          ? []
          : [{ id: "a-1", contentText: own }]
        : earlier.map((contentText) => ({ contentText })),
    );

  it("gives the old value when an earlier file had it there", async () => {
    files(NEW, ["other", OLD]);
    expect(await changedClauseFor("u-1", mail, change)).toMatchObject({
      attachmentId: "a-1",
      from: "30일",
      to: "45일",
    });
    // Only the user's own files, of this conversation, from before this mail.
    expect(findMany.mock.calls[1][0].where).toMatchObject({
      userId: "u-1",
      // Their text is loaded only when it can have the old value.
      contentText: { contains: "30일" },
      email: { userId: "u-1", threadId: "t-1", receivedAt: { lt: mail.receivedAt } },
    });
  });

  it("does not take the mail's word for the old value", async () => {
    files(NEW, []);
    expect(await changedClauseFor("u-1", mail, change)).toMatchObject({ from: null, to: "45일" });
    files("45일", ["30일"]);
    expect(await changedClauseFor("u-1", mail, change)).toMatchObject({ from: null });
  });

  it("is nothing without a change, a file or the value in it", async () => {
    files(NEW, [OLD]);
    expect(await changedClauseFor("u-1", mail, null)).toBeNull();
    files(null, [OLD]);
    expect(await changedClauseFor("u-1", mail, change)).toBeNull();
    files("다른 글", [OLD]);
    expect(await changedClauseFor("u-1", mail, change)).toBeNull();
  });
});
