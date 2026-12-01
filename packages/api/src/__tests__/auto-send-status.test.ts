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

const orgCeilingsFor = vi.hoisted(() => vi.fn());
vi.mock("../org/ceilings.js", () => ({ orgCeilingsFor }));

import { autoSendStatus } from "../agentcore/auto-send-status.js";

beforeEach(() => {
  flags.tier = true;
  flags.send = true;
  findUnique.mockReset();
  findUnique.mockResolvedValue({ plan: "FREE", role: "USER" });
  effectivePlanOrOwn.mockReset();
  effectivePlanOrOwn.mockResolvedValue("PRO");
  orgCeilingsFor.mockReset();
  orgCeilingsFor.mockResolvedValue({ autoReplyDisabled: false, agentModeCap: null });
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

  it("is org when the organization turned auto-reply off, even while auto mode is paused", async () => {
    // It stops the reply rules too; the pause only stops auto mode.
    orgCeilingsFor.mockResolvedValue({ autoReplyDisabled: true, agentModeCap: null });
    await expect(autoSendStatus("u1")).resolves.toBe("org");
    expect(orgCeilingsFor).toHaveBeenCalledWith("u1");
    flags.send = false;
    await expect(autoSendStatus("u1")).resolves.toBe("org");
  });

  it("never guesses: a failed organization lookup fails the read", async () => {
    orgCeilingsFor.mockRejectedValue(new Error("db down"));
    await expect(autoSendStatus("u1")).rejects.toThrow("db down");
  });

  it("is plan before paused: without the plan nothing sends, rules included", async () => {
    effectivePlanOrOwn.mockResolvedValue("FREE");
    flags.send = false;
    await expect(autoSendStatus("u1")).resolves.toBe("plan");
  });

  it("is paused while either flag is off", async () => {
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
