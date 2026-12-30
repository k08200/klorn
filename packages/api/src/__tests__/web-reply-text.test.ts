import { describe, expect, it } from "vitest";
import {
  fillReply,
  joinReplies,
  KEPT_REPLIES,
  keepReply,
  keptReply,
  onReplyRestored,
  restoreReply,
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

  it("leaves the people and the files as chosen", () => {
    const recipients = { everyone: true, leftOut: [], cc: "", bcc: "" };
    const files = [new File(["a"], "a.txt")];
    const filled = fillReply({ ...reply(""), recipients, files }, reply("Draft"));
    expect(filled.recipients).toBe(recipients);
    expect(filled.files).toBe(files);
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

  it("holds the files of one reply only; the other keeps its text and says so", () => {
    const files = [new File(["a"], "a.txt")];
    keepReply("f-1", { ...reply("first"), files });
    keepReply("f-2", reply("no files"));
    expect(keptReply("f-1")?.files).toBe(files);
    keepReply("f-2", { ...reply("second"), files: [new File(["b"], "b.txt")] });
    expect(keptReply("f-1")).toMatchObject({ body: "first", files: undefined, filesDropped: true });
    expect(keptReply("f-2")?.files).toHaveLength(1);
    expect(keptReply("f-2")?.filesDropped).toBeUndefined();
  });
});

describe("a reply that comes back after Send", () => {
  const files = [new File(["a"], "a.txt")];

  it("comes back as it was into an untouched box", () => {
    expect(joinReplies(null, { ...reply("sent"), files })).toMatchObject({ body: "sent", files });
  });

  it("keeps what was written meanwhile, and the files of both", () => {
    const more = [new File(["a"], "a.txt"), new File(["bb"], "b.txt")];
    const joined = joinReplies({ ...reply("more"), files: more }, { ...reply("sent"), files });
    expect(joined.body).toBe("sent\n\nmore");
    expect(joined.files?.map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
  });

  it("does not double the same text, nor keep Klorn's own draft", () => {
    expect(joinReplies(reply("sent"), reply("sent")).body).toBe("sent");
    expect(joinReplies(reply("Draft", { filledBody: "Draft" }), reply("sent")).body).toBe("sent");
  });

  it("tells the reader that is open now, and is kept for one that is not", () => {
    const seen: string[] = [];
    const stop = onReplyRestored((id, draft) => seen.push(`${id}:${draft.body}`));
    restoreReply("r-1", reply("sent"));
    stop();
    restoreReply("r-1", reply("again"));
    expect(seen).toEqual(["r-1:sent"]);
    expect(keptReply("r-1")?.body).toBe("again\n\nsent");
  });
});
