import type { CustomerReply, CustomerUndatedQuote } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  doneQuestionKey,
  formatDueAt,
  mergeCustomerReplyPages,
  quoteStatusKey,
} from "./customer-replies-model";

const dated = (emailId: string, threadKey: string, dueAt: string): CustomerReply => ({
  emailId,
  threadKey,
  from: "Customer <customer@example.com>",
  subject: "Quote",
  reason: "r",
  deadline: "5pm",
  dueAt,
  overdue: false,
});
const undated = (emailId: string, threadKey: string): CustomerUndatedQuote => ({
  emailId,
  threadKey,
  from: "Customer <customer@example.com>",
  subject: "Quote",
  reason: "r",
});

describe("mergeCustomerReplyPages", () => {
  it("orders dated rows by due time across pages and lists a thread once", () => {
    const merged = mergeCustomerReplyPages([
      { replies: [dated("b", "t2", "2026-12-08T00:00:00.000Z")] },
      {
        replies: [
          dated("a", "t1", "2026-12-07T00:00:00.000Z"),
          dated("c", "t2", "2026-12-09T00:00:00.000Z"),
        ],
      },
    ]);
    expect(merged.replies.map((r) => r.emailId)).toEqual(["a", "b"]);
  });

  it("lets a dated row win over an undated one, and the first undated over a later copy", () => {
    const merged = mergeCustomerReplyPages([
      {
        replies: [dated("a", "t1", "2026-12-07T00:00:00.000Z")],
        undatedQuotes: [undated("u1", "t1"), undated("u2", "t2")],
      },
      { replies: [], undatedQuotes: [undated("u3", "t2"), undated("u4", "t3")] },
    ]);
    expect(merged.undated.map((r) => r.emailId)).toEqual(["u2", "u4"]);
  });

  it("reads a page from an older server, without undated quotes", () => {
    expect(mergeCustomerReplyPages([{ replies: [] }])).toEqual({ replies: [], undated: [] });
  });
});

describe("row copy", () => {
  it("asks the thread question only for a request that closes its thread", () => {
    expect(doneQuestionKey({ doneScope: "thread" })).toBe(
      "today.customerReplies.done.questionThread",
    );
    expect(doneQuestionKey({})).toBe("today.customerReplies.done.question");
  });

  it("names the quote status, and nothing for a value it does not know", () => {
    expect(quoteStatusKey({ quoteStatus: "awaitingQuote" })).toBe(
      "today.customerReplies.quote.awaitingQuote",
    );
    expect(quoteStatusKey({})).toBeNull();
    expect(quoteStatusKey({ quoteStatus: "later" as never })).toBeNull();
  });

  it("formats the due instant in the given zone and keeps an unreadable value", () => {
    const at = (dueAt: string) => formatDueAt({ dueAt }, "en-US", "Asia/Seoul");
    expect(at("2026-12-07T08:00:00.000Z")).toBe("Dec 7, 5:00 PM");
    expect(at("soon")).toBe("soon");
  });

  it("prints the day alone when the mail names no hour", () => {
    // 23:59 in Seoul: the server's end of the day, which nobody wrote.
    const due = { dueAt: "2026-12-07T14:59:00.000Z", dueTimeKnown: false } as const;
    expect(formatDueAt(due, "en-US", "Asia/Seoul")).toBe("Dec 7");
    expect(formatDueAt(due, "ko-KR", "Asia/Seoul")).toBe("12월 7일");
  });
});
