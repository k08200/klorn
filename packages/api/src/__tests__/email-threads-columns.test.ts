/**
 * The thread view groups every matching mail in memory, so it must not read the
 * bodies along: one request then held the whole mailbox.
 */
import { beforeEach, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { emailMessage: { findMany } } }));

import { getEmailThreads } from "../mail/email-threads.js";

const mail = (id: string, threadId: string | null, day: number, isRead = true) => ({
  id,
  threadId,
  gmailId: `g-${id}`,
  from: `${id}@example.com`,
  subject: id,
  snippet: null,
  summary: null,
  receivedAt: new Date(Date.UTC(2027, 0, day)),
  isRead,
  priority: "NORMAL",
});

beforeEach(() => void vi.clearAllMocks());

it("reads only what a row shows, and groups as before", async () => {
  findMany.mockResolvedValue([mail("c", null, 3), mail("b", "t", 2), mail("a", "t", 1, false)]);
  const { threads, total } = await getEmailThreads("u1", { search: "x" });
  const { select } = findMany.mock.calls[0][0];
  expect(Object.keys(select)).not.toEqual(expect.arrayContaining(["body"]));
  expect(Object.keys(select)).not.toEqual(expect.arrayContaining(["htmlBody"]));
  expect(total).toBe(2);
  expect(threads.map((t) => [t.threadId, t.messageCount, t.hasUnread, t.lastMessage.id])).toEqual([
    ["g-c", 1, false, "c"],
    ["t", 2, true, "b"],
  ]);
});
