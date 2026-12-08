/**
 * docs/design/mail-cleanup-actions.md (PR4, design §4): a blocked sender's mail
 * is moved as it arrives, on Gmail, Outlook and IMAP alike.
 *   - flag off: nothing is read or written (identity with main);
 *   - the move goes to the block's mode in the row's stored account, the row
 *     leaves Klorn and its attention item closes, nothing is stamped on the
 *     learning ledger;
 *   - one arrival batch per block, action and day, the item written before the
 *     provider call and claimed by itself (the batch is never claimed); never
 *     moved twice (a provider id the ledger holds, or one an undo restored, is
 *     left alone);
 *   - starred mail, mail out of the inbox and a sender pinned to another lane
 *     stay where they are;
 *   - a failure logs its fixed code and ids, never the sender's address.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Item {
  id: string;
  batchId: string;
  userId: string;
  emailId: string;
  providerMessageId: string;
  restoredMessageId: string | null;
  linkedInboxAccountId: string | null;
  provider: string;
  priorTier: string | null;
  status: string;
  failureCode: string | null;
}

const s = vi.hoisted(() => ({
  blocks: [] as Array<Record<string, unknown>>,
  rules: [] as Array<{ conditions: unknown; actionValue: string }>,
  items: [] as Item[],
  batches: [] as Array<Record<string, unknown>>,
  calls: [] as string[],
  provider: {
    gmailBatchModify: vi.fn(async () => ({ success: true })),
    outlookMarkSpam: vi.fn(async () => ({ success: true })),
    outlookArchive: vi.fn(async () => ({ success: true })),
    imapTrash: vi.fn(async () => ({ success: true })),
    imapArchive: vi.fn(async () => ({ success: true })),
  },
  emailDeleteMany: vi.fn(async () => ({ count: 1 })),
  resolve: vi.fn(async () => {}),
  stamp: vi.fn(),
}));

vi.mock("../mail/gmail-label-actions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/gmail-label-actions.js")>();
  return { ...original, batchModifyGmail: s.provider.gmailBatchModify };
});
vi.mock("../mail/providers/dispatch.js", () => ({
  mailActionsForProvider: (provider: string) =>
    provider === "OUTLOOK"
      ? { provider, markSpam: s.provider.outlookMarkSpam, archive: s.provider.outlookArchive }
      : provider === "IMAP"
        ? { provider, trash: s.provider.imapTrash, archive: s.provider.imapArchive }
        : { provider },
}));
vi.mock("../judge/attention-resolve.js", () => ({ resolveAttentionForEmails: s.resolve }));
vi.mock("../judge/user-outcome.js", () => ({ noteEmailOutcomes: s.stamp }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

function track<T extends (...args: never[]) => unknown>(name: string, fn: T): T {
  return ((...args: never[]) => {
    s.calls.push(name);
    return fn(...args);
  }) as T;
}

vi.mock("../db.js", () => {
  const byWhere = (item: Item, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      if (key === "OR") {
        return (value as Array<Record<string, unknown>>).some((w) => byWhere(item, w));
      }
      if (value && typeof value === "object" && "in" in (value as object)) {
        return ((value as { in: unknown[] }).in as unknown[]).includes(
          item[key as keyof Item] as unknown,
        );
      }
      return item[key as keyof Item] === value;
    });
  const prisma = {
    senderBlock: {
      findMany: track("senderBlock.findMany", async (args: { where: Record<string, unknown> }) =>
        s.blocks.filter((b) => {
          if (b.userId !== args.where.userId) return false;
          const or = args.where.OR as Array<{ scope: string; value: string }> | undefined;
          return !or || or.some((w) => w.scope === b.scope && w.value === b.value);
        }),
      ),
      updateMany: track(
        "senderBlock.updateMany",
        async (args: { where: { id: string }; data: { lastAppliedAt: Date } }) => {
          const block = s.blocks.find((b) => b.id === args.where.id);
          if (block) {
            block.appliedCount = (block.appliedCount as number) + 1;
            block.lastAppliedAt = args.data.lastAppliedAt;
          }
          return { count: block ? 1 : 0 };
        },
      ),
    },
    emailRule: { findMany: track("emailRule.findMany", async () => s.rules) },
    linkedInboxAccount: {
      findFirst: track("linkedInboxAccount.findFirst", async (args: { where: { id: string } }) =>
        args.where.id === "acc-outlook"
          ? { provider: "OUTLOOK" }
          : args.where.id === "acc-imap"
            ? { provider: "IMAP" }
            : null,
      ),
    },
    emailMessage: { deleteMany: s.emailDeleteMany },
    mailActionItem: {
      count: track("mailActionItem.count", async (args: { where: Record<string, unknown> }) => {
        const { userId, OR } = args.where as { userId: string; OR: Array<Record<string, unknown>> };
        return s.items.filter((i) => i.userId === userId && byWhere(i, { OR })).length;
      }),
      create: track("mailActionItem.create", async (args: { data: Omit<Item, "id"> }) => {
        s.calls.push(`provider-free item ${args.data.emailId}`);
        const item = {
          id: `i${s.items.length + 1}`,
          restoredMessageId: null,
          status: "PENDING",
          failureCode: null,
          ...args.data,
        } as Item;
        s.items.push(item);
        return item;
      }),
      updateMany: async (args: { where: Record<string, unknown>; data: Partial<Item> }) => {
        const hit = s.items.filter((i) => byWhere(i, args.where));
        for (const item of hit) Object.assign(item, args.data);
        return { count: hit.length };
      },
      groupBy: async (args: { where: { batchId: string } }) => {
        const counts = new Map<string, number>();
        for (const i of s.items.filter((x) => x.batchId === args.where.batchId)) {
          counts.set(i.status, (counts.get(i.status) ?? 0) + 1);
        }
        return [...counts].map(([status, n]) => ({ status, _count: { _all: n } }));
      },
    },
    mailActionBatch: {
      upsert: track(
        "mailActionBatch.upsert",
        async (args: {
          where: { userId_senderBlockId_action_dayKey: Record<string, string> };
          create: Record<string, unknown>;
        }) => {
          const key = args.where.userId_senderBlockId_action_dayKey;
          const found = s.batches.find(
            (b) =>
              b.userId === key.userId &&
              b.senderBlockId === key.senderBlockId &&
              b.action === key.action &&
              b.dayKey === key.dayKey,
          );
          if (found) return { id: found.id };
          const batch = { id: `b${s.batches.length + 1}`, succeeded: 0, failed: 0, ...args.create };
          s.batches.push(batch);
          return { id: batch.id };
        },
      ),
      findUnique: vi.fn(async () => null),
    },
    // The counter bump (mail/sender-block-batch.ts): values are
    // [requested, succeeded, failed, failed, succeeded, batchId, userId].
    $executeRaw: async (sql: { strings: string[]; values: unknown[] }) => {
      if (!sql.strings.join("?").includes('UPDATE "MailActionBatch"')) return 0;
      const [dr, ds, df, , , batchId, userId] = sql.values as [
        number,
        number,
        number,
        number,
        number,
        string,
        string,
      ];
      const batch = s.batches.find(
        (b) => b.id === batchId && b.userId === userId && b.dayKey !== null,
      );
      if (!batch) return 0;
      const requested = (batch.requested as number) + dr;
      const succeeded = ((batch.succeeded as number) ?? 0) + ds;
      const failed = ((batch.failed as number) ?? 0) + df;
      const status = failed === 0 ? "DONE" : succeeded === 0 ? "FAILED" : "PARTIAL";
      Object.assign(batch, { requested, succeeded, failed, status });
      return 1;
    },
    // No rollback here: the Postgres suite proves the commit is one transaction.
    $transaction: async (fn: (db: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: {} };
});

const { enforceSenderBlockOnArrival } = await import("../mail/sender-block-enforce.js");

const NOW = new Date("2026-12-05T10:00:00Z");
const ADDRESS = "news@shop.example";

function arrival(over: Record<string, unknown> = {}) {
  return {
    emailId: "e1",
    providerMessageId: "gm-1",
    from: `Shop News <${ADDRESS}>`,
    labels: ["INBOX", "CATEGORY_PROMOTIONS"],
    isStarred: false,
    linkedInboxAccountId: null,
    ...over,
  };
}

function block(over: Record<string, unknown> = {}) {
  return {
    id: "blk-1",
    userId: "u1",
    scope: "SENDER",
    value: ADDRESS,
    mode: "SPAM",
    linkedInboxAccountId: null,
    appliedCount: 0,
    lastAppliedAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  s.blocks = [block()];
  s.rules = [{ conditions: { from: [ADDRESS] }, actionValue: "SILENT" }];
  s.items = [];
  s.batches = [];
  s.calls = [];
  vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
  vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
  vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("flag off", () => {
  it.each([
    "SENDER_BLOCK_ENABLED",
    "MAIL_CLEANUP_ENABLED",
    "MAIL_SPAM_ACTIONS_ENABLED",
  ])("with %s off nothing is read, written or moved", async (flag) => {
    vi.stubEnv(flag, "");
    expect(await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW)).toBe("off");
    expect(s.calls).toEqual([]);
    expect(s.provider.gmailBatchModify).not.toHaveBeenCalled();
  });

  it("in cohort mode only the cohort's mail is looked up", async () => {
    vi.stubEnv("SENDER_BLOCK_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    expect(await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW)).toBe("off");
    expect(s.calls).toEqual([]);
  });
});

describe("moving a blocked sender's mail", () => {
  it("Gmail: reports spam in the primary account, records it first, and the row leaves", async () => {
    expect(await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW)).toBe("moved");
    expect(s.provider.gmailBatchModify).toHaveBeenCalledTimes(1);
    expect(s.provider.gmailBatchModify).toHaveBeenCalledWith(
      "u1",
      ["gm-1"],
      { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
      null,
    );
    expect(s.calls.indexOf("mailActionItem.create")).toBeGreaterThan(-1);
    expect(s.batches).toEqual([
      expect.objectContaining({
        userId: "u1",
        senderBlockId: "blk-1",
        action: "spam",
        dayKey: "2026-12-05",
        source: "BLOCK",
        status: "DONE",
        requested: 1,
        succeeded: 1,
        failed: 0,
      }),
    ]);
    expect(s.items).toEqual([
      expect.objectContaining({ emailId: "e1", status: "DONE", priorTier: "SILENT" }),
    ]);
    expect(s.emailDeleteMany).toHaveBeenCalledWith({ where: { userId: "u1", id: { in: ["e1"] } } });
    expect(s.resolve).toHaveBeenCalledWith("u1", ["e1"], expect.anything());
    expect(s.stamp).not.toHaveBeenCalled();
    expect(s.blocks[0]).toMatchObject({ appliedCount: 1, lastAppliedAt: NOW });
  });

  it("Outlook: moves to Junk in the row's own linked account", async () => {
    const mail = arrival({
      emailId: "e2",
      providerMessageId: "outlook:me@contoso.example:AAMk-2",
      linkedInboxAccountId: "acc-outlook",
    });
    expect(await enforceSenderBlockOnArrival("u1", mail, "SILENT", NOW)).toBe("moved");
    expect(s.provider.outlookMarkSpam).toHaveBeenCalledWith(
      "u1",
      "outlook:me@contoso.example:AAMk-2",
      "acc-outlook",
    );
    expect(s.items[0]).toMatchObject({ provider: "OUTLOOK", linkedInboxAccountId: "acc-outlook" });
  });

  it("IMAP: a Trash block trashes in the row's IMAP account", async () => {
    s.blocks = [block({ mode: "TRASH" })];
    const mail = arrival({
      emailId: "e3",
      providerMessageId: "imap:7:42",
      linkedInboxAccountId: "acc-imap",
    });
    expect(await enforceSenderBlockOnArrival("u1", mail, "SILENT", NOW)).toBe("moved");
    expect(s.provider.imapTrash).toHaveBeenCalledWith("u1", "imap:7:42", "acc-imap");
    expect(s.batches[0]).toMatchObject({ action: "trash" });
  });

  it.each([
    ["Gmail", arrival()],
    ["Outlook", arrival({ providerMessageId: "outlook:x:1", linkedInboxAccountId: "acc-outlook" })],
    ["IMAP", arrival({ providerMessageId: "imap:7:1", linkedInboxAccountId: "acc-imap" })],
  ])("%s: the same message arriving again is never moved twice", async (_name, mail) => {
    s.blocks = [block({ mode: "ARCHIVE" })];
    expect(await enforceSenderBlockOnArrival("u1", mail, "SILENT", NOW)).toBe("moved");
    const again = { ...mail, emailId: "e-again" };
    expect(await enforceSenderBlockOnArrival("u1", again, "SILENT", NOW)).toBe("seen");
    const moves =
      s.provider.gmailBatchModify.mock.calls.length +
      s.provider.outlookArchive.mock.calls.length +
      s.provider.imapArchive.mock.calls.length;
    expect(moves).toBe(1);
    expect(s.items).toHaveLength(1);
  });

  it("leaves a mail an undo restored under a new id (IMAP) where the user put it", async () => {
    s.items = [
      {
        id: "old",
        batchId: "b0",
        userId: "u1",
        emailId: "e0",
        providerMessageId: "imap:7:1",
        restoredMessageId: "imap:7:99",
        linkedInboxAccountId: "acc-imap",
        provider: "IMAP",
        priorTier: "SILENT",
        status: "UNDONE",
        failureCode: null,
      },
    ];
    const mail = arrival({ providerMessageId: "imap:7:99", linkedInboxAccountId: "acc-imap" });
    expect(await enforceSenderBlockOnArrival("u1", mail, "SILENT", NOW)).toBe("seen");
    expect(s.provider.imapTrash).not.toHaveBeenCalled();
  });

  it("puts a second mail of the same day in the same batch, and a new day in a new one", async () => {
    await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW);
    await enforceSenderBlockOnArrival(
      "u1",
      arrival({ emailId: "e2", providerMessageId: "gm-2" }),
      "SILENT",
      NOW,
    );
    await enforceSenderBlockOnArrival(
      "u1",
      arrival({ emailId: "e3", providerMessageId: "gm-3" }),
      "SILENT",
      new Date("2026-12-06T00:00:01Z"),
    );
    expect(s.batches.map((b) => [b.dayKey, b.requested, b.succeeded])).toEqual([
      ["2026-12-05", 2, 2],
      ["2026-12-06", 1, 1],
    ]);
  });

  it("matches a domain block and leaves other senders alone", async () => {
    s.blocks = [block({ scope: "DOMAIN", value: "shop.example" })];
    s.rules = [{ conditions: { fromDomain: ["shop.example"] }, actionValue: "SILENT" }];
    const deals = arrival({ from: "deals@shop.example" });
    expect(await enforceSenderBlockOnArrival("u1", deals, "SILENT", NOW)).toBe("moved");
    const other = arrival({ emailId: "e9", providerMessageId: "gm-9", from: "a@other.example" });
    expect(await enforceSenderBlockOnArrival("u1", other, "QUEUE", NOW)).toBe("not_blocked");
    expect(s.provider.gmailBatchModify).toHaveBeenCalledTimes(1);
  });
});

describe("the arrival batch", () => {
  it("counts by increments: a failure then a success leave it PARTIAL", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    s.provider.gmailBatchModify.mockResolvedValueOnce({ error: "Gmail not connected" } as never);
    await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW);
    await enforceSenderBlockOnArrival(
      "u1",
      arrival({ emailId: "e2", providerMessageId: "gm-2" }),
      "SILENT",
      NOW,
    );
    expect(s.batches).toEqual([
      expect.objectContaining({ requested: 2, succeeded: 1, failed: 1, status: "PARTIAL" }),
    ]);
  });

  it("an undo that starts while the mail moves: the item goes to the day's fresh batch", async () => {
    s.provider.gmailBatchModify.mockImplementationOnce(async () => {
      // claimUndo detached the batch (dayKey cleared) while the provider call ran.
      s.batches[0].dayKey = null;
      s.batches[0].status = "UNDOING";
      return { success: true };
    });
    expect(await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW)).toBe("moved");
    expect(s.batches).toHaveLength(2);
    expect(s.batches[0]).toMatchObject({ dayKey: null, status: "UNDOING", requested: 0 });
    expect(s.batches[1]).toMatchObject({
      dayKey: "2026-12-05",
      requested: 1,
      succeeded: 1,
      status: "DONE",
    });
    expect(s.items[0]).toMatchObject({ batchId: s.batches[1].id, status: "DONE" });
  });
});

describe("left where it is", () => {
  it("a starred mail", async () => {
    const out = await enforceSenderBlockOnArrival(
      "u1",
      arrival({ isStarred: true }),
      "SILENT",
      NOW,
    );
    expect(out).toBe("exempt");
    expect(s.items).toEqual([]);
  });

  it("a mail already in spam or trash", async () => {
    for (const label of ["SPAM", "TRASH"]) {
      const out = await enforceSenderBlockOnArrival("u1", arrival({ labels: [label] }), null, NOW);
      expect(out).toBe("exempt");
    }
    expect(s.provider.gmailBatchModify).not.toHaveBeenCalled();
  });

  it("a sender of a blocked domain the user pinned to another lane (the exact pin wins)", async () => {
    s.blocks = [block({ scope: "DOMAIN", value: "shop.example" })];
    s.rules = [
      { conditions: { from: ["ceo@shop.example"] }, actionValue: "PUSH" },
      { conditions: { fromDomain: ["shop.example"] }, actionValue: "SILENT" },
    ];
    const ceo = arrival({ from: "ceo@shop.example" });
    expect(await enforceSenderBlockOnArrival("u1", ceo, "PUSH", NOW)).toBe("exempt");
    expect(s.provider.gmailBatchModify).not.toHaveBeenCalled();
  });

  it("another user's block never applies", async () => {
    s.blocks = [block({ userId: "u2" })];
    expect(await enforceSenderBlockOnArrival("u1", arrival(), "QUEUE", NOW)).toBe("not_blocked");
  });
});

describe("failures", () => {
  it("record the item FAILED and log the code and ids, never the sender's address", async () => {
    s.provider.gmailBatchModify.mockResolvedValueOnce({ error: "Gmail not connected" } as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW)).toBe("failed");
    expect(s.items[0]).toMatchObject({ status: "FAILED", failureCode: "NOT_CONNECTED" });
    expect(s.batches[0]).toMatchObject({ status: "FAILED", succeeded: 0, failed: 1 });
    expect(s.emailDeleteMany).not.toHaveBeenCalled();
    const logged = [...warn.mock.calls, ...error.mock.calls].flat().map(String).join("\n");
    expect(logged).toContain("code=NOT_CONNECTED");
    expect(logged).toContain("emailId=e1");
    expect(logged).not.toContain(ADDRESS);
    expect(logged).not.toContain("shop.example");
  });

  it("a thrown lookup never escapes to the persist path", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { prisma } = await import("../db.js");
    vi.spyOn(prisma.senderBlock, "findMany").mockRejectedValueOnce(new Error("db down"));
    await expect(enforceSenderBlockOnArrival("u1", arrival(), "SILENT", NOW)).resolves.toBe(
      "failed",
    );
  });
});
