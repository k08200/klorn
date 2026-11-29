/**
 * Sent-history evidence helpers (#678, epic #1844). Since per-contact consent
 * they only feed suggestions (autonomy-suggestions.ts), never a grant.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

import { humanAuthored, soleRecipientMailbox } from "../agentcore/auto-mode-sent-evidence.js";

describe("soleRecipientMailbox", () => {
  it("is the one plain mailbox of the To, lowercased", () => {
    expect(soleRecipientMailbox("Jane <JANE@Example.com>")).toBe("jane@example.com");
    expect(soleRecipientMailbox("jane@example.com")).toBe("jane@example.com");
  });

  it("is null for group mail, a non-mailbox or a non-ASCII address", () => {
    expect(soleRecipientMailbox("a@x.com, b@x.com")).toBeNull();
    expect(soleRecipientMailbox("Jane <jane@x.com>, Ann <ann@x.com>")).toBeNull();
    expect(soleRecipientMailbox("not an address")).toBeNull();
    expect(soleRecipientMailbox("Kate@example.com")).toBeNull();
  });
});

describe("humanAuthored", () => {
  it("is true for a send Klorn saw the user write or approve", () => {
    expect(humanAuthored({ gmailId: "m1", threadId: "t", origin: "user" })).toBe(true);
    expect(humanAuthored({ gmailId: "m1", threadId: "t", origin: "approved" })).toBe(true);
  });

  it("is true for a Sent-scan row that started its own Gmail thread", () => {
    expect(humanAuthored({ gmailId: "m1", threadId: "m1", origin: null })).toBe(true);
  });

  it("is false for a Sent-scan reply (an auto-responder only replies) or a threadless row", () => {
    expect(humanAuthored({ gmailId: "m1", threadId: "t9", origin: null })).toBe(false);
    expect(humanAuthored({ gmailId: "m1", threadId: null, origin: null })).toBe(false);
  });
});
