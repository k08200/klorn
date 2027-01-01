import { describe, expect, it, vi } from "vitest";

vi.mock("../user-timezone.js", () => ({ getUserTimeZone: async () => "Asia/Seoul" }));
vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

import { DRAFT_MODEL } from "../llm/openai.js";
import { draftModelFor } from "../mail/reply-draft-writer.js";
import { namesEventTime } from "../pim/event-proposal.js";

describe("which mail offers the calendar button", () => {
  const offers = (subject: string, body: string) =>
    namesEventTime("u1", { subject, body, receivedAt: new Date("2027-01-01T03:00:00Z") });

  it.each([
    ["a day and a time", "Lunch", "Shall we meet on January 8, 2027 at 3pm?"],
    ["a day and a time in Korean", "미팅", "1월 8일 오후 3시에 만날 수 있을까요?"],
    ["only a clock time", "Call", "Can you talk at 4pm?"],
  ])("%s", async (_name, subject, body) => {
    expect(await offers(subject, body)).toBe(true);
  });
  it.each([
    ["no day and no time", "Thanks", "The files look good."],
    [
      "a day that was over when it arrived",
      "Report",
      "The report of December 1, 2026 is attached.",
    ],
  ])("not: %s", async (_name, subject, body) => {
    expect(await offers(subject, body)).toBe(false);
  });
});

describe("the model a draft is written by", () => {
  it("is Free's own on Free, and the pinned one for everybody else", () => {
    const free = { userModel: "claude-haiku-5-5" } as Parameters<typeof draftModelFor>[0];
    expect(draftModelFor(free)).toBe("claude-haiku-5-5");
    expect(draftModelFor({ ...free, quotaScope: "pro" } as typeof free)).toBe(DRAFT_MODEL);
    expect(draftModelFor(undefined)).toBe(DRAFT_MODEL);
  });
});
