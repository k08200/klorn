import { beforeEach, describe, expect, it, vi } from "vitest";

const sentFindMany = vi.hoisted(() => vi.fn());
// relationship-loader (the SENT_EVIDENCE_WHERE source) imports modules that
// also bind `prisma`; only `db.sentMessage.findMany` is ever called here.
vi.mock("../db.js", () => ({ db: { sentMessage: { findMany: sentFindMany } }, prisma: {} }));

import { countUserSendsTo } from "../agentcore/auto-mode-sent-evidence.js";
import { SENT_EVIDENCE_WHERE, SENT_SCAN_LIMIT } from "../judge/v3/relationship-loader.js";

interface SentFixture {
  gmailId: string;
  threadId: string | null;
  to: string;
  origin: string | null;
}

/** A Sent-scan reply (origin null) in someone else's thread, to jane only. */
function reply(id: string, overrides: Partial<SentFixture> = {}): SentFixture {
  return {
    gmailId: id,
    threadId: `thread-of-${id}`,
    to: "jane@example.com",
    origin: null,
    ...overrides,
  };
}

/** A Sent-scan send that started its own Gmail thread (threadId === gmailId). */
function started(id: string, overrides: Partial<SentFixture> = {}): SentFixture {
  return { gmailId: id, threadId: id, to: "jane@example.com", origin: null, ...overrides };
}

// Block body: a function returned from beforeEach runs as cleanup after the test.
beforeEach(() => {
  sentFindMany.mockReset();
});

describe("countUserSendsTo — the world-anchored grant for unattended replies", () => {
  it("counts sends whose To is exactly that one mailbox, case-insensitively", async () => {
    sentFindMany.mockResolvedValue([
      started("a", { to: "Jane <jane@example.com>" }),
      reply("b", { to: "JANE@EXAMPLE.COM" }),
      // Substring look-alikes the LIKE prefilter also returns must not count.
      started("c", { to: "notjane@example.com" }),
      started("d", { to: "jane@example.com.evil.test" }),
    ]);
    await expect(countUserSendsTo("u1", "Jane@Example.com")).resolves.toEqual({
      sends: 2,
      authored: 1,
    });
  });

  it("does not count a send with other To recipients (reply-all, group mail)", async () => {
    sentFindMany.mockResolvedValue([
      started("a", { to: "bob@example.com, jane@example.com" }),
      started("b", { to: "Jane <jane@example.com>, Ann <ann@example.com>" }),
      started("c"),
    ]);
    await expect(countUserSendsTo("u1", "jane@example.com")).resolves.toEqual({
      sends: 1,
      authored: 1,
    });
  });

  it("never counts a Sent-scan reply as authored: an auto-responder only ever replies", async () => {
    // Two canned / out-of-office replies an attacker triggered by mailing the
    // user twice: two sends, zero proof a human wrote either.
    sentFindMany.mockResolvedValue([reply("r1"), reply("r2")]);
    await expect(countUserSendsTo("u1", "jane@example.com")).resolves.toEqual({
      sends: 2,
      authored: 0,
    });
  });

  it("counts a send Klorn saw the user write or approve as authored, reply or not", async () => {
    sentFindMany.mockResolvedValue([
      reply("u", { origin: "user" }),
      reply("p", { origin: "approved" }),
    ]);
    await expect(countUserSendsTo("u1", "jane@example.com")).resolves.toEqual({
      sends: 2,
      authored: 2,
    });
  });

  it("does not treat a threadless row as starting a thread (non-Gmail sends have no threadId)", async () => {
    sentFindMany.mockResolvedValue([started("x", { threadId: null })]);
    await expect(countUserSendsTo("u1", "jane@example.com")).resolves.toEqual({
      sends: 1,
      authored: 0,
    });
  });

  it("reads only the user's own evidence sends (Klorn auto-replies never count)", async () => {
    sentFindMany.mockResolvedValue([]);
    await countUserSendsTo("u1", "jane@example.com");
    const args = sentFindMany.mock.calls[0]?.[0];
    expect(args.where).toMatchObject({ userId: "u1", ...SENT_EVIDENCE_WHERE });
    expect(args.where.to).toMatchObject({ contains: "jane@example.com", mode: "insensitive" });
    expect(args.take).toBe(SENT_SCAN_LIMIT);
  });

  it("escapes LIKE wildcards in the address", async () => {
    sentFindMany.mockResolvedValue([]);
    await countUserSendsTo("u1", "j_a%ne@example.com");
    expect(sentFindMany.mock.calls[0]?.[0].where.to.contains).toBe("j\\_a\\%ne@example.com");
  });

  it("answers null (unknown, so no send) for an address that is not a plain mailbox", async () => {
    await expect(countUserSendsTo("u1", "not an address")).resolves.toBeNull();
    await expect(countUserSendsTo("u1", "")).resolves.toBeNull();
    expect(sentFindMany).not.toHaveBeenCalled();
  });

  it("lets a lookup failure throw, so the sweep fails closed", async () => {
    sentFindMany.mockRejectedValue(new Error("db down"));
    await expect(countUserSendsTo("u1", "jane@example.com")).rejects.toThrow("db down");
  });
});
