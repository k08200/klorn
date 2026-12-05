/**
 * The htmlBody retention sweep and its rehydrate (mail/html-body-prune.ts).
 *
 * The thing worth guarding here is not "does it delete": it is that it only
 * ever drops a copy it can get back. Every refusal below is a row whose HTML
 * would be unrecoverable if the sweep took it.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  emailMessage: {
    findMany: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  linkedInboxAccount: {
    findFirst: vi.fn(async () => null as { id: string } | null),
    findMany: vi.fn(async () => [] as Array<{ id: string; userId: string }>),
  },
  userToken: {
    findMany: vi.fn(async () => [] as Array<{ userId: string }>),
  },
}));
const gmailFetchMock = vi.hoisted(() => ({ fetchGmailEmailById: vi.fn() }));
const gmailMock = vi.hoisted(() => ({ resolveMailClient: vi.fn() }));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../mail/gmail-fetch.js", () => gmailFetchMock);
vi.mock("../mail/gmail.js", () => gmailMock);
vi.mock("../report-db-failure.js", () => ({
  captureDbFailure: vi.fn(),
  logDbFailure: vi.fn(),
}));

import {
  HTML_BODY_RETENTION_DAYS,
  htmlBodyPruneCutoff,
  isHtmlBodyPruneEnabled,
  rehydrateHtmlBody,
  runHtmlBodyPruneSweep,
} from "../mail/html-body-prune.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

type Row = { id: string; userId: string; linkedInboxAccountId: string | null; createdAt: Date };

const OLD = new Date("2026-01-01T00:00:00.000Z");

function row(
  id: string,
  linkedInboxAccountId: string | null = null,
  userId = "u1",
  createdAt = OLD,
): Row {
  return { id, userId, linkedInboxAccountId, createdAt };
}

/** One findMany page, then an empty tail. */
function pages(...rows: Row[]) {
  prismaMock.emailMessage.findMany.mockReset();
  prismaMock.emailMessage.findMany.mockResolvedValueOnce(rows).mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.emailMessage.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.linkedInboxAccount.findFirst.mockResolvedValue(null);
  prismaMock.linkedInboxAccount.findMany.mockResolvedValue([]);
  prismaMock.userToken.findMany.mockResolvedValue([{ userId: "u1" }]);
  delete process.env.HTML_BODY_PRUNE_ENABLED;
});

afterEach(() => {
  delete process.env.HTML_BODY_PRUNE_ENABLED;
});

describe("flag", () => {
  it("is off unless explicitly enabled", () => {
    expect(isHtmlBodyPruneEnabled()).toBe(false);
    process.env.HTML_BODY_PRUNE_ENABLED = "false";
    expect(isHtmlBodyPruneEnabled()).toBe(false);
    process.env.HTML_BODY_PRUNE_ENABLED = "yes";
    expect(isHtmlBodyPruneEnabled()).toBe(false);
  });

  it("accepts true and 1", () => {
    process.env.HTML_BODY_PRUNE_ENABLED = "true";
    expect(isHtmlBodyPruneEnabled()).toBe(true);
    process.env.HTML_BODY_PRUNE_ENABLED = "1";
    expect(isHtmlBodyPruneEnabled()).toBe(true);
  });
});

describe("cutoff", () => {
  it("is the retention window before now", () => {
    expect(htmlBodyPruneCutoff(NOW).getTime()).toBe(
      NOW.getTime() - HTML_BODY_RETENTION_DAYS * DAY_MS,
    );
  });

  it("keeps .env.example telling operators the real window", () => {
    // The window is a number an operator reads off .env.example before
    // deciding whether to turn the sweep on. Changing the constant without
    // the line is a silent lie about how much mail keeps its HTML — it had
    // already drifted once, within a day of shipping.
    const envExample = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf-8");
    const line = envExample.split("\n").find((l) => l.includes("HTML_BODY_PRUNE_ENABLED"));
    expect(line, "HTML_BODY_PRUNE_ENABLED is not documented in .env.example").toBeTruthy();
    expect(line).toContain(`after ${HTML_BODY_RETENTION_DAYS}d`);
  });

  it("keeps the window inside a range a human chose", () => {
    // Not a pin on the exact number — that would churn on every tuning pass.
    // This catches the typo that silently disables the sweep (0) or keeps
    // everything forever (3000), neither of which any test above would see.
    expect(HTML_BODY_RETENTION_DAYS).toBeGreaterThanOrEqual(7);
    expect(HTML_BODY_RETENTION_DAYS).toBeLessThanOrEqual(180);
  });

  it("selects on createdAt, not the forgeable receivedAt header", async () => {
    pages();
    await runHtmlBodyPruneSweep(NOW);
    const where = prismaMock.emailMessage.findMany.mock.calls[0]?.[0]?.where;
    expect(where?.AND).toContainEqual({ createdAt: { lt: htmlBodyPruneCutoff(NOW) } });
    expect(JSON.stringify(where)).not.toContain("receivedAt");
  });
});

describe("sweep", () => {
  it("clears htmlBody and stamps the prune time on primary-account mail", async () => {
    pages(row("m1"));
    prismaMock.emailMessage.updateMany.mockResolvedValue({ count: 1 });

    expect(await runHtmlBodyPruneSweep(NOW)).toBe(1);
    expect(prismaMock.emailMessage.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: { in: ["m1"] } }),
      data: { htmlBody: null, htmlBodyPrunedAt: NOW },
    });
  });

  it("re-asserts the prune predicate on the write, so a row re-synced mid-sweep is spared", async () => {
    pages(row("m1"));
    await runHtmlBodyPruneSweep(NOW);
    const where = prismaMock.emailMessage.updateMany.mock.calls[0]?.[0]?.where;
    expect(where).toMatchObject({
      htmlBody: { not: null },
      createdAt: { lt: htmlBodyPruneCutoff(NOW) },
    });
  });

  it("never prunes a non-Google linked row — there is no body fetch to get it back", async () => {
    // Outlook, IMAP and a linked id that no longer exists are one case to this
    // query: no GOOGLE row comes back for any of them.
    pages(row("m1", "linked-1", "u1"));
    prismaMock.linkedInboxAccount.findMany.mockResolvedValue([]);
    prismaMock.userToken.findMany.mockResolvedValue([{ userId: "u1" }]);

    expect(await runHtmlBodyPruneSweep(NOW)).toBe(0);
    expect(prismaMock.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  it("never prunes on another user's linked account", async () => {
    pages(row("m1", "linked-1", "u1"));
    // The account is GOOGLE, but it belongs to someone else: the ownership
    // scope is the only thing stopping it from vouching for this mail.
    prismaMock.linkedInboxAccount.findMany.mockResolvedValue([{ id: "linked-1", userId: "u2" }]);

    expect(await runHtmlBodyPruneSweep(NOW)).toBe(0);
    expect(prismaMock.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  it("prunes a linked GOOGLE row", async () => {
    pages(row("m1", "linked-1", "u1"));
    prismaMock.linkedInboxAccount.findMany.mockResolvedValue([{ id: "linked-1", userId: "u1" }]);
    prismaMock.emailMessage.updateMany.mockResolvedValue({ count: 1 });

    expect(await runHtmlBodyPruneSweep(NOW)).toBe(1);
  });

  it("resolves providers once per page, not once per row", async () => {
    pages(row("m1", "linked-1", "u1"), row("m2", "linked-1", "u1"), row("m3", "linked-2", "u1"));
    await runHtmlBodyPruneSweep(NOW);
    expect(prismaMock.linkedInboxAccount.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.linkedInboxAccount.findMany.mock.calls[0]?.[0]?.where?.id?.in).toEqual([
      "linked-1",
      "linked-2",
    ]);
  });

  it("never prunes when the primary Google token can no longer fetch", async () => {
    // Six production users were in exactly this state on 2026-11-30 ("[GOOGLE]
    // No refresh_token and token expired"). Clearing their HTML would destroy
    // it: nothing can fetch it back until they reconnect, and they may not.
    pages(row("m1"));
    prismaMock.userToken.findMany.mockResolvedValue([]); // no live refresh token

    expect(await runHtmlBodyPruneSweep(NOW)).toBe(0);
    expect(prismaMock.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  it("asks only for primary tokens that still hold a refresh token", async () => {
    pages(row("m1"));
    await runHtmlBodyPruneSweep(NOW);
    expect(prismaMock.userToken.findMany).toHaveBeenCalledWith({
      where: { userId: { in: ["u1"] }, provider: "google", refreshToken: { not: null } },
      select: { userId: true },
    });
  });

  it("never prunes a linked account awaiting reconnect", async () => {
    pages(row("m1", "linked-1"));
    await runHtmlBodyPruneSweep(NOW);
    expect(prismaMock.linkedInboxAccount.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["linked-1"] }, provider: "GOOGLE", needsReconnect: false },
      select: { id: true, userId: true },
    });
  });

  it("needs no primary-token query at all for linked-account mail", async () => {
    pages(row("m1", "linked-1"));
    await runHtmlBodyPruneSweep(NOW);
    expect(prismaMock.userToken.findMany).not.toHaveBeenCalled();
  });

  it("needs no provider query at all for primary-account mail", async () => {
    pages(row("m1"));
    await runHtmlBodyPruneSweep(NOW);
    expect(prismaMock.linkedInboxAccount.findMany).not.toHaveBeenCalled();
  });

  it("advances past a full page it cannot prune instead of stalling behind it", async () => {
    // The starvation case. A user's IMAP mail keeps its HTML by design, so a
    // full page of it sits at the head of the createdAt order forever. Paging
    // by "the oldest N that still match" would re-read that page every round
    // and never reach the Gmail mail behind it — the sweep would silently do
    // nothing while the database kept filling.
    // The mock answers the cursor rather than a call count, so this fails if
    // the sweep stops advancing it — a counted sequence would hand over the
    // next page regardless and prove nothing.
    const blocked = [
      row("imap1", "linked-1", "u1", new Date("2026-01-01T00:00:00.000Z")),
      row("imap2", "linked-1", "u1", new Date("2026-01-02T00:00:00.000Z")),
    ];
    const reachable = [
      row("g1", null, "u1", new Date("2026-01-03T00:00:00.000Z")),
      row("g2", null, "u1", new Date("2026-01-04T00:00:00.000Z")),
    ];
    prismaMock.emailMessage.findMany.mockReset();
    prismaMock.emailMessage.findMany.mockImplementation(async (args: Record<string, never>) => {
      const after = (args?.where as { AND?: Array<{ OR?: unknown }> })?.AND?.find((c) => c.OR) as
        | { OR: Array<{ createdAt?: { gt?: Date } }> }
        | undefined;
      const from = after?.OR?.[0]?.createdAt?.gt;
      if (!from) return blocked;
      if (from.getTime() === new Date("2026-01-02T00:00:00.000Z").getTime()) return reachable;
      return [];
    });
    prismaMock.linkedInboxAccount.findMany.mockResolvedValue([]); // not GOOGLE
    prismaMock.emailMessage.updateMany.mockResolvedValue({ count: 2 });

    expect(await runHtmlBodyPruneSweep(NOW, 2)).toBe(2);
    expect(prismaMock.emailMessage.findMany).toHaveBeenCalledTimes(3);
  });

  it("carries a keyset cursor past the last row of the previous page", async () => {
    const first = [row("a", null, "u1", new Date("2026-01-01T00:00:00.000Z"))];
    prismaMock.emailMessage.findMany.mockReset();
    prismaMock.emailMessage.findMany.mockResolvedValueOnce(first).mockResolvedValue([]);
    prismaMock.emailMessage.updateMany.mockResolvedValue({ count: 1 });

    await runHtmlBodyPruneSweep(NOW, 1);
    const second = prismaMock.emailMessage.findMany.mock.calls[1]?.[0];
    expect(second?.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(second?.where?.AND).toContainEqual({
      OR: [
        { createdAt: { gt: new Date("2026-01-01T00:00:00.000Z") } },
        { createdAt: new Date("2026-01-01T00:00:00.000Z"), id: { gt: "a" } },
      ],
    });
  });

  it("keeps paging while rounds are productive", async () => {
    const page = (n: number) => Array.from({ length: 2 }, (_, i) => row(`p${n}m${i}`));
    prismaMock.emailMessage.findMany.mockReset();
    prismaMock.emailMessage.findMany
      .mockResolvedValueOnce(page(1))
      .mockResolvedValueOnce(page(2))
      .mockResolvedValue([]);
    prismaMock.emailMessage.updateMany.mockResolvedValue({ count: 2 });

    expect(await runHtmlBodyPruneSweep(NOW, 2)).toBe(4);
    expect(prismaMock.emailMessage.findMany).toHaveBeenCalledTimes(3);
  });

  it("reports a failure and returns what it managed, never throwing", async () => {
    prismaMock.emailMessage.findMany.mockReset();
    prismaMock.emailMessage.findMany.mockRejectedValue(new Error("db down"));
    await expect(runHtmlBodyPruneSweep(NOW)).resolves.toBe(0);
  });
});

describe("rehydrate", () => {
  const PRUNED = {
    gmailId: "g1",
    linkedInboxAccountId: null,
    htmlBody: null,
    htmlBodyPrunedAt: NOW,
  };

  it("fetches the body back for a pruned primary-account mail, without the attachments", async () => {
    gmailFetchMock.fetchGmailEmailById.mockResolvedValue({ htmlBody: "<p>back</p>" });

    expect(await rehydrateHtmlBody("u1", PRUNED)).toBe("<p>back</p>");
    // null, not a resolved client: fetchGmailEmailById branches on this
    // argument, and a non-null one takes the "linked-inbox auth error" path
    // that deliberately does not flag a dead PRIMARY token.
    expect(gmailFetchMock.fetchGmailEmailById).toHaveBeenCalledWith("u1", "g1", null, {
      skipAttachments: true,
    });
    expect(gmailMock.resolveMailClient).not.toHaveBeenCalled();
  });

  it("passes a linked account's own client", async () => {
    prismaMock.linkedInboxAccount.findFirst.mockResolvedValue({ id: "linked-1" });
    gmailMock.resolveMailClient.mockResolvedValue({ auth: true });
    gmailFetchMock.fetchGmailEmailById.mockResolvedValue({ htmlBody: "<p>back</p>" });

    expect(await rehydrateHtmlBody("u1", { ...PRUNED, linkedInboxAccountId: "linked-1" })).toBe(
      "<p>back</p>",
    );
    expect(gmailFetchMock.fetchGmailEmailById).toHaveBeenCalledWith(
      "u1",
      "g1",
      { auth: true },
      {
        skipAttachments: true,
      },
    );
  });

  it("does not fetch for a linked account that is not a live GOOGLE one", async () => {
    prismaMock.linkedInboxAccount.findFirst.mockResolvedValue(null);
    expect(
      await rehydrateHtmlBody("u1", { ...PRUNED, linkedInboxAccountId: "linked-1" }),
    ).toBeNull();
    expect(prismaMock.linkedInboxAccount.findFirst).toHaveBeenCalledWith({
      where: { id: "linked-1", userId: "u1", provider: "GOOGLE", needsReconnect: false },
      select: { id: true },
    });
    expect(gmailFetchMock.fetchGmailEmailById).not.toHaveBeenCalled();
  });

  it("gives up and returns null when the provider stalls past the deadline", async () => {
    vi.useFakeTimers();
    gmailFetchMock.fetchGmailEmailById.mockReturnValue(new Promise(() => {}));
    const result = rehydrateHtmlBody("u1", PRUNED);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toBeNull();
    vi.useRealTimers();
  });

  it("does not fetch for mail that simply never had HTML", async () => {
    expect(await rehydrateHtmlBody("u1", { ...PRUNED, htmlBodyPrunedAt: null })).toBeNull();
    expect(gmailFetchMock.fetchGmailEmailById).not.toHaveBeenCalled();
  });

  it("does not fetch for a row selected without the prune columns", async () => {
    // A caller may hand over a row whose select left these out. `undefined`
    // must read as "not pruned": the strict `!== null` form read it as
    // "pruned" and sent every such read to Google.
    // htmlBody IS selected and null — a plain-text mail — but the prune
    // column is absent. This is the shape the detail route's own tests build,
    // and the strict form sent it to Google and answered 500.
    const partial = { gmailId: "g1", linkedInboxAccountId: null, htmlBody: null } as Parameters<
      typeof rehydrateHtmlBody
    >[1];
    expect(await rehydrateHtmlBody("u1", partial)).toBeNull();
    expect(gmailFetchMock.fetchGmailEmailById).not.toHaveBeenCalled();
  });

  it("does not fetch when the row still holds its HTML", async () => {
    expect(await rehydrateHtmlBody("u1", { ...PRUNED, htmlBody: "<p>here</p>" })).toBeNull();
    expect(gmailFetchMock.fetchGmailEmailById).not.toHaveBeenCalled();
  });

  it("degrades to null when the primary token can no longer fetch", async () => {
    prismaMock.userToken.findMany.mockResolvedValue([]);
    expect(await rehydrateHtmlBody("u1", PRUNED)).toBeNull();
    expect(gmailFetchMock.fetchGmailEmailById).not.toHaveBeenCalled();
  });

  it("degrades to null when a linked account's client cannot be resolved", async () => {
    prismaMock.linkedInboxAccount.findFirst.mockResolvedValue({ id: "linked-1" });
    gmailMock.resolveMailClient.mockResolvedValue(null);
    expect(
      await rehydrateHtmlBody("u1", { ...PRUNED, linkedInboxAccountId: "linked-1" }),
    ).toBeNull();
    expect(gmailFetchMock.fetchGmailEmailById).not.toHaveBeenCalled();
  });

  it("degrades to null when the provider throws", async () => {
    gmailMock.resolveMailClient.mockResolvedValue({ auth: true });
    gmailFetchMock.fetchGmailEmailById.mockRejectedValue(new Error("502"));
    expect(await rehydrateHtmlBody("u1", PRUNED)).toBeNull();
  });

  it("degrades to null when the fetched mail has an empty body", async () => {
    gmailMock.resolveMailClient.mockResolvedValue({ auth: true });
    gmailFetchMock.fetchGmailEmailById.mockResolvedValue({ htmlBody: "" });
    expect(await rehydrateHtmlBody("u1", PRUNED)).toBeNull();
  });
});
