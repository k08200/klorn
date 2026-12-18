import { describe, expect, it } from "vitest";
import { CHAT_CARDS } from "../../../web/src/lib/chat-cards";

// routes/chat-conversations.ts hands a card only to a client that names it;
// the web renders both, so a missing name would hide its own cards.
describe("web chat cards", () => {
  it("names the mail clean-up card and the calendar change card", () => {
    expect(CHAT_CARDS).toEqual(["mailAction", "eventChange"]);
  });
});
