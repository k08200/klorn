import { beforeEach, describe, expect, it, vi } from "vitest";

// Controllable device-table state for isDeviceSessionValid.
// Declared before vi.mock so the (lazily-invoked) factory closes over it.
const deviceState = { rowExists: false, count: 0, lastActiveAt: undefined as Date | undefined };
const update = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("../db.js", () => {
  const device = {
    findUnique: vi.fn(async () =>
      deviceState.rowExists ? { id: "d1", lastActiveAt: deviceState.lastActiveAt } : null,
    ),
    count: vi.fn(async () => deviceState.count),
    update,
  };
  const prisma = { device, user: { findUnique: vi.fn(async () => null) } };
  return { prisma, db: prisma };
});

const { isDeviceSessionValid, signToken } = await import("../auth.js");
const token = signToken({ userId: "u-1", email: "a@b.com" });

describe("isDeviceSessionValid — session revocation on logout/kick", () => {
  beforeEach(() => {
    deviceState.rowExists = false;
    deviceState.count = 0;
    deviceState.lastActiveAt = undefined;
    update.mockClear();
  });

  it("asks the table on every request, and stamps the use once a minute", async () => {
    deviceState.rowExists = true;
    deviceState.lastActiveAt = new Date(Date.now() - 50_000);
    expect(await isDeviceSessionValid(token)).toBe(true);
    expect(update).not.toHaveBeenCalled();
    deviceState.lastActiveAt = new Date(Date.now() - 61_000);
    expect(await isDeviceSessionValid(token)).toBe(true);
    expect(update).toHaveBeenCalledOnce();
    // Signed out a moment later: nothing remembers that it was valid.
    deviceState.rowExists = false;
    expect(await isDeviceSessionValid(token)).toBe(false);
  });

  it("rejects a session unused for 30 days, and does not revive it", async () => {
    deviceState.rowExists = true;
    deviceState.lastActiveAt = new Date(Date.now() - 31 * 86_400_000);
    expect(await isDeviceSessionValid(token)).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("accepts a token whose device row is present", async () => {
    deviceState.rowExists = true;
    expect(await isDeviceSessionValid(token)).toBe(true);
  });

  it("rejects a kicked token while the user still has other devices", async () => {
    deviceState.rowExists = false;
    deviceState.count = 2;
    expect(await isDeviceSessionValid(token)).toBe(false);
  });

  it("rejects a logged-out token even when it was the user's LAST device (H1)", async () => {
    // logout deletes this token's device row, dropping the user to zero devices.
    // The legacy "0 devices = allow through" branch must no longer re-accept it:
    // every real session has registered a device since 2026-03, and any
    // pre-device-tracking token expired long ago (7d TTL).
    deviceState.rowExists = false;
    deviceState.count = 0;
    expect(await isDeviceSessionValid(token)).toBe(false);
  });
});
