/**
 * Support replies on the web (SUPPORT_REPLY): the pure rules behind the approval card and the bell.
 * Run from the api suite because the web package has no unit-test runner.
 */
import { describe, expect, it } from "vitest";
import {
  approvalModel,
  type PendingActionItem,
  supportReplyPatch,
} from "../../../web/src/app/assistant/approvals/model";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import {
  mailRowParts,
  SUPPORT_REPLY_NOTICE,
  supportReplyParts,
} from "../../../web/src/lib/notification-center";
import { SUPPORT_REPLY_NOTICE as API_NOTICE } from "../support-reply/store.js";

const action = (over: Partial<PendingActionItem> = {}): PendingActionItem => ({
  id: "a1",
  conversationId: "c1",
  conversationTitle: null,
  status: "PENDING",
  toolName: "send_email",
  toolArgs: { to: "help@shop.example", subject: "Re: Lamp", body: " Hello\n" },
  targetLabel: null,
  reasoning: "Shop Help asks for a last confirmation.",
  result: null,
  createdAt: "2027-03-01T00:00:00Z",
  draftVersion: "v1",
  ...over,
});

describe("the approval card of a support reply", () => {
  it("leaves every other card as it was", () => {
    const model = approvalModel(action());
    expect(model.support).toBeNull();
    expect(model.why).toBe("Shop Help asks for a last confirmation.");
  });

  it("carries the points, the notice, the text as stored and its version", () => {
    const model = approvalModel(action({ supportReply: { points: ["Look at this.", ""] } }));
    expect(model.support).toEqual({
      points: ["Look at this."],
      notice: "Shop Help asks for a last confirmation.",
      subject: "Re: Lamp",
      body: " Hello\n",
      draftVersion: "v1",
    });
    expect(model.why).toBeNull();
    expect(model.sendsMail).toBe(true);
  });

  it("saves only what was changed", () => {
    const stored = { subject: "Re: Lamp", body: "Hello" };
    expect(supportReplyPatch(stored, stored)).toEqual({});
    expect(supportReplyPatch(stored, { subject: "Re: Lamp ", body: "Hi" })).toEqual({ body: "Hi" });
  });
});

describe("the bell", () => {
  it("shows the notice as written, not as a sender and a subject", () => {
    expect(SUPPORT_REPLY_NOTICE).toBe(API_NOTICE);
    const n = {
      id: "n1",
      type: SUPPORT_REPLY_NOTICE,
      title: "Answered · Done",
      message: "Shop: it is done.\n\nHello,",
      isRead: false,
      sourceEmailId: "e1",
      createdAt: "2027-03-01T00:00:00Z",
    } as Parameters<typeof mailRowParts>[0];
    expect(mailRowParts(n)).toEqual({ who: n.title, subject: n.message, person: false });
    expect(supportReplyParts(n)).toEqual({ said: "Shop: it is done.", text: "Hello," });
    expect(supportReplyParts({ ...n, message: "Please answer it." })).toEqual({
      said: "Please answer it.",
      text: "",
    });
    expect(supportReplyParts({ ...n, type: "reminder" })).toBeNull();
  });
});

it("has its words in every language of the app", () => {
  const keys = Object.keys(en).filter((key) => key.startsWith("supportReply."));
  expect(keys.length).toBeGreaterThan(7);
  for (const words of [ko, zh] as Record<string, string>[]) {
    for (const key of keys) expect(words[key], key).toBeTruthy();
  }
});
