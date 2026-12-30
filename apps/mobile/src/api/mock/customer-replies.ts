/**
 * Today's customer replies for the mock transport (scenario `customerReplies`):
 * a Gmail quote request that closes its thread, a Naver mail closed alone, and
 * a Gmail request the user cannot close. Closing is kept in memory, as the
 * server keeps its marker, so "Mark as done" and its undo can be driven.
 */
import type { CustomerReply, CustomerUndatedQuote } from "@klorn/contract";

const HOUR_MS = 3_600_000;

export function createCustomerRepliesMock() {
  const closed = new Set<string>();
  const dated = (now: number): CustomerReply[] => [
    {
      emailId: "creply-quote",
      threadKey: '[null,"thread-quote"]',
      from: "한서윤 <seoyun@example.com>",
      subject: "간판 견적 문의",
      reason: "오늘 오후 5시까지 견적 부탁드립니다",
      deadline: "오늘 오후 5시",
      dueAt: new Date(now + 2 * HOUR_MS).toISOString(),
      overdue: false,
      quoteStatus: "awaitingQuote",
      canMarkDone: true,
      doneScope: "thread",
      linkedInboxAccountId: null,
    },
    {
      emailId: "creply-plain",
      threadKey: '[null,"thread-plain"]',
      from: "오지훈 <jihun@example.com>",
      subject: "납품 일정 확인",
      reason: "오늘 중으로 회신 부탁드립니다",
      deadline: "오늘",
      // "Today" names no hour, so the row shows the day only.
      dueAt: new Date(now - 24 * HOUR_MS).toISOString(),
      dueTimeKnown: false,
      overdue: true,
      linkedInboxAccountId: null,
    },
  ];
  const undated = (): CustomerUndatedQuote[] => [
    {
      emailId: "creply-naver",
      threadKey: '["linked-naver",null,"creply-naver"]',
      from: "문가은 <gaeun@example.com>",
      subject: "현수막 견적",
      reason: "현수막 견적 좀 보내주실 수 있을까요",
      canMarkDone: true,
      linkedInboxAccountId: "linked-naver",
    },
  ];
  const canClose = (emailId: string) =>
    [...dated(0), ...undated()].some((row) => row.emailId === emailId && row.canMarkDone);
  return {
    dated: (now: number) => dated(now).filter((row) => !closed.has(row.emailId)),
    undated: () => undated().filter((row) => !closed.has(row.emailId)),
    /** False for a mail that is unknown or cannot be closed (the server's 404). */
    setDone(emailId: string, done: boolean): boolean {
      if (!canClose(emailId)) return false;
      if (done) closed.add(emailId);
      else closed.delete(emailId);
      return true;
    },
  };
}
