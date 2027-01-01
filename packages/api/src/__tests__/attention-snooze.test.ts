import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.fn();
const update = vi.fn();

vi.mock("../db.js", () => ({
  prisma: {
    attentionItem: {
      findFirst: (args: unknown) => findFirst(args),
      update: (args: unknown) => update(args),
    },
  },
}));

import { snoozeAttentionItem } from "../judge/attention-snooze.js";

describe("snoozeAttentionItem", () => {
  beforeEach(() => {
    findFirst.mockReset();
    update.mockReset();
  });

  it("returns not_found and never mutates when the item isn't the user's", async () => {
    findFirst.mockResolvedValue(null);

    const res = await snoozeAttentionItem("u1", "i1", new Date(Date.now() + 3_600_000));

    expect(res).toEqual({ ok: false, reason: "not_found" });
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "i1", userId: "u1" },
      select: { id: true, source: true, sourceId: true },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("snoozes an owned item to SNOOZED with cleared amplification and resolution reason", async () => {
    findFirst.mockResolvedValue({ id: "i1" });
    update.mockResolvedValue({});
    const until = new Date(Date.now() + 3_600_000);

    const res = await snoozeAttentionItem("u1", "i1", until);

    expect(res).toEqual({ ok: true });
    // resolvedReason is cleared because snooze leaves RESOLVED: an aging stamp
    // must not ride along and make a later rollback reopen an item some other
    // path resolved.
    expect(update).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: {
        status: "SNOOZED",
        snoozedUntil: until,
        lastAmplifiedAt: null,
        resolvedReason: null,
      },
    });
  });
});
