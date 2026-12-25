import { describe, expect, it } from "vitest";
import {
  fillReply,
  KEPT_REPLIES,
  keepReply,
  keptReply,
  typedText,
} from "../../../web/src/app/email/[id]/reply-text.js";

const reply = (body: string, extra: Record<string, unknown> = {}) => ({
  to: "dana@example.com",
  subject: "Re: Contract",
  body,
  candidateProfile: null,
  ...extra,
});

describe("whose text is in the reply", () => {
  it("counts what was typed, and a draft of Klorn's that was changed", () => {
    expect(typedText(null)).toBeNull();
    expect(typedText(reply(" \n"))).toBeNull();
    expect(typedText(reply("Hello"))).toBe("Hello");
    expect(typedText(reply("Draft", { filledBody: "Draft" }))).toBeNull();
    expect(typedText(reply("Draft!", { filledBody: "Draft" }))).toBe("Draft!");
  });

  it("puts Klorn's text in and leaves the address and the subject", () => {
    const open = { ...reply(""), to: "new@example.com", subject: "Mine" };
    expect(fillReply(open, reply("Draft"))).toEqual({
      ...reply("Draft"),
      to: "new@example.com",
      subject: "Mine",
      filledBody: "Draft",
    });
    expect(fillReply(null, reply("Draft"))).toMatchObject({ to: "dana@example.com" });
    expect(fillReply(reply("", { to: " ", subject: "" }), reply("Draft"))).toMatchObject({
      to: "dana@example.com",
      subject: "Re: Contract",
    });
  });

  it("leaves the people chosen for Reply all", () => {
    const recipients = { everyone: true, leftOut: [], cc: "", bcc: "" };
    expect(fillReply({ ...reply(""), recipients }, reply("Draft")).recipients).toBe(recipients);
  });
});

describe("unsent replies while other mail is read", () => {
  it("keeps one per mail, drops a sent one, and forgets the oldest", () => {
    keepReply("m-0", reply("zero"));
    keepReply("m-1", reply("one"));
    expect(keptReply("m-0")?.body).toBe("zero");
    keepReply("m-1", null);
    expect(keptReply("m-1")).toBeNull();
    for (let i = 2; i <= KEPT_REPLIES + 1; i++) keepReply(`m-${i}`, reply(String(i)));
    expect(keptReply("m-0")).toBeNull();
    expect(keptReply("m-2")?.body).toBe("2");
  });
});
