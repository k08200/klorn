import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GmailLabelEvent } from "../mail/gmail-fetch.js";

// Read/star/label changes made in Gmail arrive as label events on the history
// slice the per-minute sync already fetches. These tests pin how the events are
// folded onto a stored row and which rows are written.

const findMany = vi.fn();
const update = vi.fn();
vi.mock("../db.js", () => {
  const prisma = { emailMessage: { findMany, update } };
  return { prisma, db: prisma };
});

const logDbFailure = vi.fn();
const captureDbFailure = vi.fn();
vi.mock("../report-db-failure.js", () => ({
  logDbFailure: (...a: unknown[]) => logDbFailure(...a),
  captureDbFailure: (...a: unknown[]) => captureDbFailure(...a),
}));

const { applyHistoryLabelEvents, labelsAfterEvents } = await import(
  "../mail/history-label-sync.js"
);

function removed(gmailId: string, ...labels: string[]): GmailLabelEvent {
  return { gmailId, added: [], removed: labels, labelIds: null };
}
function added(gmailId: string, ...labels: string[]): GmailLabelEvent {
  return { gmailId, added: labels, removed: [], labelIds: null };
}
function stored(gmailId: string, labels: string[]) {
  return {
    id: `row-${gmailId}`,
    gmailId,
    labels,
    isRead: !labels.includes("UNREAD"),
    isStarred: labels.includes("STARRED"),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  update.mockResolvedValue({ id: "x" });
});

describe("labelsAfterEvents", () => {
  it("applies removals and additions in history order", () => {
    expect(labelsAfterEvents(["INBOX", "UNREAD"], [removed("m", "UNREAD")])).toEqual(["INBOX"]);
    expect(
      labelsAfterEvents(["INBOX", "UNREAD"], [removed("m", "UNREAD"), added("m", "UNREAD")]),
    ).toEqual(["INBOX", "UNREAD"]);
  });

  it("does not repeat a label that is already there", () => {
    expect(labelsAfterEvents(["INBOX", "STARRED"], [added("m", "STARRED")])).toEqual([
      "INBOX",
      "STARRED",
    ]);
  });

  it("takes the full label list when Gmail sends one, then applies later events on top", () => {
    const full: GmailLabelEvent = {
      gmailId: "m",
      added: ["STARRED"],
      removed: [],
      labelIds: ["INBOX", "STARRED", "IMPORTANT"],
    };
    expect(labelsAfterEvents(["INBOX", "UNREAD"], [full])).toEqual([
      "INBOX",
      "STARRED",
      "IMPORTANT",
    ]);
    expect(labelsAfterEvents(["INBOX", "UNREAD"], [full, removed("m", "IMPORTANT")])).toEqual([
      "INBOX",
      "STARRED",
    ]);
  });
});

describe("applyHistoryLabelEvents", () => {
  it("does nothing without events", async () => {
    expect(await applyHistoryLabelEvents("user-1", null, [])).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("reads only this account's rows for the changed messages", async () => {
    findMany.mockResolvedValue([]);

    await applyHistoryLabelEvents("user-1", "acct-1", [
      removed("a", "UNREAD"),
      added("b", "STARRED"),
      added("a", "STARRED"),
    ]);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", linkedInboxAccountId: "acct-1", gmailId: { in: ["a", "b"] } },
      select: { id: true, gmailId: true, labels: true, isRead: true, isStarred: true },
    });
  });

  it("reads the rows in chunks, so a week of changes never overflows a query", async () => {
    findMany.mockResolvedValue([]);
    const events = Array.from({ length: 2500 }, (_, i) => removed(`m${i}`, "UNREAD"));

    await applyHistoryLabelEvents("user-1", null, events);

    const sizes = findMany.mock.calls.map(
      ([args]) => (args as { where: { gmailId: { in: string[] } } }).where.gmailId.in.length,
    );
    expect(sizes).toEqual([1000, 1000, 500]);
  });

  // Klorn's own mark-read and star write only isRead / isStarred, so a row's
  // labels can still say UNREAD after Klorn marked it read (mail/gmail.ts).
  it("writes a message marked unread in Gmail after Klorn marked it read", async () => {
    findMany.mockResolvedValue([{ ...stored("a", ["INBOX", "UNREAD"]), isRead: true }]);

    await applyHistoryLabelEvents("user-1", null, [added("a", "UNREAD")]);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { labels: ["INBOX", "UNREAD"], isRead: false, isStarred: false },
      }),
    );
  });

  it("keeps Klorn's read state when an event does not mention UNREAD or STARRED", async () => {
    findMany.mockResolvedValue([
      { ...stored("a", ["INBOX", "UNREAD", "STARRED"]), isRead: true, isStarred: false },
    ]);

    await applyHistoryLabelEvents("user-1", null, [added("a", "IMPORTANT")]);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          labels: ["INBOX", "UNREAD", "STARRED", "IMPORTANT"],
          isRead: true,
          isStarred: false,
        },
      }),
    );
  });

  it("takes read and star state from a full label list", async () => {
    findMany.mockResolvedValue([{ ...stored("a", ["INBOX"]), isRead: true, isStarred: true }]);
    const full: GmailLabelEvent = {
      gmailId: "a",
      added: [],
      removed: [],
      labelIds: ["INBOX", "UNREAD"],
    };

    await applyHistoryLabelEvents("user-1", null, [full]);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { labels: ["INBOX", "UNREAD"], isRead: false, isStarred: false },
      }),
    );
  });

  it("writes a message read in Gmail, with read and star state derived from its labels", async () => {
    findMany.mockResolvedValue([stored("a", ["INBOX", "UNREAD"])]);

    const written = await applyHistoryLabelEvents("user-1", null, [removed("a", "UNREAD")]);

    expect(written).toBe(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "row-a" },
      data: { labels: ["INBOX"], isRead: true, isStarred: false },
      select: { id: true },
    });
  });

  it("writes a message starred in Gmail", async () => {
    findMany.mockResolvedValue([stored("a", ["INBOX"])]);

    await applyHistoryLabelEvents("user-1", null, [added("a", "STARRED")]);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { labels: ["INBOX", "STARRED"], isRead: true, isStarred: true },
      }),
    );
  });

  it("does not write when the label set did not change", async () => {
    findMany.mockResolvedValue([stored("a", ["INBOX", "STARRED"])]);
    const reordered: GmailLabelEvent = {
      gmailId: "a",
      added: [],
      removed: [],
      labelIds: ["STARRED", "INBOX"],
    };

    const written = await applyHistoryLabelEvents("user-1", null, [
      removed("a", "UNREAD"),
      reordered,
    ]);

    expect(written).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("skips a message that is not stored", async () => {
    findMany.mockResolvedValue([]);

    expect(await applyHistoryLabelEvents("user-1", null, [removed("a", "UNREAD")])).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("leaves a message that left the INBOX to reconcile", async () => {
    findMany.mockResolvedValue([stored("a", ["INBOX", "SENT", "UNREAD"])]);

    await applyHistoryLabelEvents("user-1", null, [removed("a", "INBOX", "UNREAD")]);

    expect(update).not.toHaveBeenCalled();
  });

  it("keeps writing the other rows when one write fails, and reports the failure", async () => {
    findMany.mockResolvedValue([stored("a", ["INBOX", "UNREAD"]), stored("b", ["INBOX"])]);
    update.mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce({ id: "row-b" });

    const written = await applyHistoryLabelEvents("user-1", null, [
      removed("a", "UNREAD"),
      added("b", "STARRED"),
    ]);

    expect(written).toBe(1);
    expect(update).toHaveBeenCalledTimes(2);
    expect(logDbFailure).toHaveBeenCalledTimes(1);
    expect(captureDbFailure).toHaveBeenCalledTimes(1);
  });
});
