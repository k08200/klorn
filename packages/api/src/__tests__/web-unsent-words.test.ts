// Pins keptUnsent (packages/web/src/lib/unsent-words.ts): what an update would lose.
import { beforeEach, describe, expect, it } from "vitest";
import { keepReply } from "../../../web/src/app/email/[id]/reply-text";
import {
  forgetComposeDraft,
  keepComposeDraft,
  resetComposeDrafts,
} from "../../../web/src/components/mail/compose-draft-store";
import {
  keepForwardDraft,
  resetForwardDrafts,
} from "../../../web/src/components/mail/forward-draft-store";
import {
  handToChat,
  resetChatSession,
  updateChatSession,
} from "../../../web/src/lib/chat-turn-store";
import { alsoUnsent, keptUnsent } from "../../../web/src/lib/unsent-words";

const FILE = new File(["x"], "terms.txt");
const mail = { from: null, to: "", subject: "", body: "", files: [] as File[] };
const forward = { to: "", cc: "", note: "", leftOut: [] as string[] };
const reply = { to: "a@example.com", subject: "Re: Hi", body: "", filledBody: "" };

describe("words and files an update would lose", () => {
  beforeEach(() => {
    resetComposeDrafts();
    resetForwardDrafts();
    resetChatSession();
    keepReply("e-1", null);
  });

  it("is nothing at the start", () => {
    expect(keptUnsent()).toBe(false);
  });

  it("counts a closed new mail, also one with only a file, until it is gone", () => {
    keepComposeDraft(1, { ...mail, files: [FILE] });
    expect(keptUnsent()).toBe(true);
    forgetComposeDraft(1);
    expect(keptUnsent()).toBe(false);
  });

  it("counts a closed forward with words, not one with only its files chosen", () => {
    keepForwardDraft("e-1", { ...forward, leftOut: ["a-1"] });
    expect(keptUnsent()).toBe(false);
    keepForwardDraft("e-1", { ...forward, note: "See below" });
    expect(keptUnsent()).toBe(true);
  });

  it("counts a reply somebody wrote, changed or gave a file, not Klorn's untouched one", () => {
    const klorns = { ...reply, body: "Klorn's text", filledBody: "Klorn's text" };
    keepReply("e-1", klorns);
    expect(keptUnsent()).toBe(false);
    keepReply("e-1", { ...klorns, body: "Klorn's text, changed" });
    expect(keptUnsent()).toBe(true);
    keepReply("e-1", { ...klorns, files: [FILE] });
    expect(keptUnsent()).toBe(true);
    keepReply("e-1", { ...reply, body: "Mine" });
    expect(keptUnsent()).toBe(true);
  });

  it("counts words typed for the assistant, not a question a button put there", () => {
    handToChat("What is due today?");
    expect(keptUnsent()).toBe(false);
    updateChatSession({ input: "What is due today? And tomorrow?" });
    expect(keptUnsent()).toBe(true);
  });

  it("asks a screen that keeps its own words, as long as it is there", () => {
    const gone = alsoUnsent(() => true);
    expect(keptUnsent()).toBe(true);
    gone();
    expect(keptUnsent()).toBe(false);
  });
});
