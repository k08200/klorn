import { describe, expect, it } from "vitest";
import type { AutoResponseHeaders } from "../mail/auto-response-headers.js";
import { forbidsAutoResponse, isAutoSubmitted } from "../mail/auto-response-headers.js";
import { neverArrived } from "../mail/outgoing-mail.js";

describe("neverArrived — mail that left this mailbox, or never left it", () => {
  it.each([
    ["a sent mail", ["SENT"]],
    ["a sent mail with other labels", ["SENT", "IMPORTANT", "CATEGORY_PERSONAL"]],
    ["a draft", ["DRAFT"]],
  ])("%s never arrived", (_name, labels) => {
    expect(neverArrived(labels)).toBe(true);
  });

  it.each([
    ["mail the user sent to themselves", ["SENT", "INBOX", "UNREAD"]],
    ["a received mail", ["INBOX"]],
    ["an archived received mail", ["CATEGORY_UPDATES"]],
    ["mail in spam", ["SPAM"]],
    ["mail with no labels (IMAP and Outlook producers)", []],
  ])("%s is kept", (_name, labels) => {
    expect(neverArrived(labels)).toBe(false);
  });
});

describe("isAutoSubmitted — a machine sent it, whoever's address it carries", () => {
  const headers = (autoSubmitted: string | null): AutoResponseHeaders => ({
    autoSubmitted,
    precedence: null,
    listId: null,
    xAutoreply: null,
    xAutorespond: null,
    xAutoResponseSuppress: null,
  });

  it.each([
    "auto-replied",
    "auto-generated",
    "Auto-Replied; owner=x",
    "",
    "no\nauto-replied",
  ])("%j is automatic", (value) => {
    expect(isAutoSubmitted(headers(value))).toBe(true);
  });

  it.each([null, "no", "No"])("%j is not", (value) => {
    expect(isAutoSubmitted(headers(value))).toBe(false);
  });

  it("is about who sent it, not whether it may be answered: list mail is not automatic", () => {
    const list = { ...headers(null), listId: "<team.example>" };
    expect(isAutoSubmitted(list)).toBe(false);
    expect(forbidsAutoResponse(list)).toBe(true);
  });
});
