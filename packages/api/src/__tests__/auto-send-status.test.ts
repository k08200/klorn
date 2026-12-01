/**
 * Whether auto mode can send for this user at all, as the settings screen
 * states it (epic #1844, PR2): the same three conditions the scheduler checks
 * before its sweep (automation-scheduler.ts), so the screen never says sending
 * is off while it is on, or on while the plan does not include it.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { user: { findUnique } }, db: {} }));
const flags = vi.hoisted(() => ({ tier: true, send: true }));
vi.mock("../ops/feature-flags.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ops/feature-flags.js")>()),
  tierV2Enabled: () => flags.tier,
  autoModeSendEnabled: () => flags.send,
}));
const effectivePlanOrOwn = vi.hoisted(() => vi.fn());
vi.mock("../org/effective-tier.js", () => ({ effectivePlanOrOwn }));

import { autoSendStatus } from "../agentcore/auto-send-status.js";

beforeEach(() => {
  flags.tier = true;
  flags.send = true;
  findUnique.mockReset();
  findUnique.mockResolvedValue({ plan: "FREE", role: "USER" });
  effectivePlanOrOwn.mockReset();
  effectivePlanOrOwn.mockResolvedValue("PRO");
});

describe("autoSendStatus", () => {
  it("is on when both flags are on and the effective plan includes auto-reply", async () => {
    await expect(autoSendStatus("u1")).resolves.toBe("on");
    // The effective plan (an org seat counts), not the raw one.
    expect(effectivePlanOrOwn).toHaveBeenCalledWith({ id: "u1", plan: "FREE" });
  });

  it("is plan when the effective plan does not include it, or the user is gone", async () => {
    effectivePlanOrOwn.mockResolvedValue("FREE");
    await expect(autoSendStatus("u1")).resolves.toBe("plan");
    findUnique.mockResolvedValue(null);
    await expect(autoSendStatus("u1")).resolves.toBe("plan");
  });

  it("is paused while either flag is off, whatever the plan", async () => {
    flags.send = false;
    await expect(autoSendStatus("u1")).resolves.toBe("paused");
    flags.send = true;
    flags.tier = false;
    await expect(autoSendStatus("u1")).resolves.toBe("paused");
  });

  it("checks what the scheduler checks before its sweep", () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "automation-scheduler.ts"),
      "utf8",
    );
    const at = src.indexOf("await runAutoModeSweep(");
    const gate = src.slice(Math.max(0, at - 1200), at);
    for (const check of ["tierV2Enabled()", "autoModeSendEnabled()", '"email_auto_reply"']) {
      expect(gate, check).toContain(check);
    }
  });
});
