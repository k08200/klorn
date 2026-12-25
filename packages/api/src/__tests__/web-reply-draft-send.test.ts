/**
 * Web reply-draft panel: the AI-draft Send names the mail it answers — the pure
 * request builder in packages/web/src/app/email/[id]/reply-draft-send.ts.
 * The route side (stamp, chip, threading, ownership) is pinned by
 * routes-email-send-in-reply-to.test.ts.
 */

import { describe, expect, it } from "vitest";
import {
  replyDraftSendRequest,
  replyWithFilesForm,
} from "../../../web/src/app/email/[id]/reply-draft-send";

const DRAFT = {
  to: "  Carol <carol@example.com> ",
  subject: "Re: Lunch?",
  body: "Sure, 3pm.\n\n— Y",
  candidateProfile: null,
};

describe("replyDraftSendRequest", () => {
  it("posts to /api/email/send with the mail it answers", () => {
    const request = replyDraftSendRequest("mail-1", DRAFT);
    expect(request.path).toBe("/api/email/send");
    expect(request.body.inReplyToEmailId).toBe("mail-1");
  });

  it("sends the confirmed bytes unchanged and nothing else", () => {
    expect(replyDraftSendRequest("mail-1", DRAFT).body).toEqual({
      to: "  Carol <carol@example.com> ",
      subject: "Re: Lunch?",
      body: "Sure, 3pm.\n\n— Y",
      inReplyToEmailId: "mail-1",
    });
  });
});

describe("replyWithFilesForm", () => {
  it("names the same mail and people as the reply without files", () => {
    const extra = { cc: ["a@example.com", "b@example.com"], bcc: ["c@example.com"] };
    const file = new File(["x"], "terms.txt", { type: "text/plain" });
    const form = replyWithFilesForm(replyDraftSendRequest("mail-1", DRAFT, extra), [file, file]);
    expect(form.get("to")).toBe(DRAFT.to);
    expect(form.get("inReplyToEmailId")).toBe("mail-1");
    expect(JSON.parse(String(form.get("cc")))).toEqual(extra.cc);
    expect(JSON.parse(String(form.get("bcc")))).toEqual(extra.bcc);
    expect(form.getAll("files")).toHaveLength(2);
  });

  it("names no extra people when there are none", () => {
    const form = replyWithFilesForm(replyDraftSendRequest("mail-1", DRAFT), []);
    expect([form.has("cc"), form.has("bcc")]).toEqual([false, false]);
  });
});
