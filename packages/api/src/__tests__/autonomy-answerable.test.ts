/**
 * Who an approval can never do anything for (epic #1844): the unattended
 * guards always refuse the user's own addresses and machine senders. One rule
 * for the suggestions and for a typed address, so the screen never lists
 * someone as allowed whom Klorn will never answer.
 */

import { expect, it, vi } from "vitest";

const loadOwnAddresses = vi.hoisted(() => vi.fn());
vi.mock("../pim/coattendance/coattendance-store.js", () => ({ loadOwnAddresses }));
vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

import { loadNeverAnswered } from "../agentcore/autonomy-answerable.js";

it("is true for the user's own addresses and machine senders only", async () => {
  loadOwnAddresses.mockResolvedValue(new Set(["me@mine.test"]));
  const neverAnswered = await loadNeverAnswered("u1");
  expect(loadOwnAddresses).toHaveBeenCalledWith("u1");
  expect(neverAnswered("me@mine.test")).toBe(true);
  expect(neverAnswered("no-reply@shop.example")).toBe(true);
  expect(neverAnswered("jane@example.com")).toBe(false);
});
