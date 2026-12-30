import { expect, it } from "vitest";
import { blockedSendersOpen } from "./sections";

it("opens Blocked senders only when both the build and the server have it", () => {
  expect(blockedSendersOpen(true, { senderBlock: true })).toBe(true);
  expect(blockedSendersOpen(false, { senderBlock: true })).toBe(false);
  expect(blockedSendersOpen(true, { senderBlock: false })).toBe(false);
  expect(blockedSendersOpen(true, {})).toBe(false);
  expect(blockedSendersOpen(true, undefined)).toBe(false);
});
