/**
 * A draft a newer one replaced is stored REJECTED, but the user never turned it
 * down: the rejection learner must not count it.
 */

import { expect, it, vi } from "vitest";

const count = vi.fn(async (_args: unknown) => 1);
const remember = vi.fn(async () => {});
vi.mock("../db.js", () => {
  const prisma = {
    memory: { findFirst: async () => null, updateMany: async () => ({ count: 1 }) },
    pendingAction: { count },
  };
  return { prisma, db: prisma };
});
vi.mock("../learning/memory.js", () => ({ remember }));

const { learnFromRejection } = await import("../learning/pattern-learner.js");
const { SUPERSEDED_RESULT } = await import("../agentcore/superseded-proposal.js");

it("counts rejections without the replaced drafts, and keeps rows with no result", async () => {
  await learnFromRejection("u1", "send_email", "why", null);
  expect(remember).toHaveBeenCalledTimes(1);
  expect(count.mock.calls[0][0]).toMatchObject({
    where: {
      userId: "u1",
      status: "REJECTED",
      OR: [{ result: null }, { result: { not: SUPERSEDED_RESULT } }],
    },
  });
});
