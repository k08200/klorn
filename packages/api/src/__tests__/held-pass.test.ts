import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findMany: vi.fn(), claim: vi.fn() }));
const bytes = vi.hoisted(() => new Map<string, number>());

vi.mock("../db.js", () => {
  // Mails of the primary inbox: no line in front of a mailbox (held-line.ts).
  const heldSend = { findMany: db.findMany, updateMany: db.claim, findUnique: async () => null };
  const prisma = { heldSend };
  return { prisma, db: prisma };
});
vi.mock("../mail/held-files.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/held-files.js")>()),
  heldFileBytes: async (id: string) => bytes.get(id) ?? 0,
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { LARGE_MAIL_BYTES, type Release, takeAttachmentTurn } from "../mail/attachment-turn.js";
import { flushDueHeldSends } from "../mail/send-queue.js";

/** The mails that got as far as being claimed for sending. */
const claimed: string[] = [];

beforeEach(() => {
  claimed.length = 0;
  // Another worker has each of them: the pass ends at the claim.
  db.claim.mockImplementation(async ({ where }: { where: { id: string } }) => {
    claimed.push(where.id);
    return { count: 0 };
  });
});

it("a mail that waits for its turn does not hold up the ones without files", async () => {
  bytes.set("large", LARGE_MAIL_BYTES + 1);
  bytes.set("large-2", LARGE_MAIL_BYTES + 1);
  db.findMany.mockResolvedValue([
    { id: "large" },
    { id: "plain" },
    { id: "large-2" },
    { id: "plain-2" },
  ]);
  const release = (await takeAttachmentTurn(null)) as Release;
  const pass = flushDueHeldSends();
  await vi.waitFor(() => expect(claimed).toEqual(["plain", "plain-2"]));
  release();
  await pass;
  expect(claimed).toEqual(["plain", "plain-2", "large", "large-2"]);
});
