import { describe, expect, it } from "vitest";
import { LOCK_GRACE_MS, locksOnReturn } from "../app/AppLock";
import { methodOf, unlockResultOf } from "./app-lock";

describe("methodOf", () => {
  it("names the plugin's biometry types", () => {
    expect(methodOf(1, true)).toBe("touchId");
    expect(methodOf(2, true)).toBe("faceId");
    expect(methodOf(3, true)).toBe("fingerprint");
    expect(methodOf(4, true)).toBe("face");
    expect(methodOf(5, true)).toBe("iris");
  });

  it("falls back to the passcode when nothing is enrolled", () => {
    expect(methodOf(2, false)).toBe("passcode");
    expect(methodOf(0, true)).toBe("passcode");
  });
});

describe("unlockResultOf", () => {
  it("treats every cancel as a cancel, not an error", () => {
    expect(unlockResultOf("userCancel")).toBe("cancel");
    expect(unlockResultOf("appCancel")).toBe("cancel");
    expect(unlockResultOf("systemCancel")).toBe("cancel");
  });

  it("reports a device that can no longer lock as unavailable", () => {
    expect(unlockResultOf("passcodeNotSet")).toBe("unavailable");
    expect(unlockResultOf("noDeviceCredential")).toBe("unavailable");
    expect(unlockResultOf("biometryNotAvailable")).toBe("unavailable");
  });

  it("reports anything else as a failure", () => {
    expect(unlockResultOf("authenticationFailed")).toBe("failed");
    expect(unlockResultOf("biometryLockout")).toBe("failed");
    expect(unlockResultOf(undefined)).toBe("failed");
  });
});

describe("locksOnReturn", () => {
  const t0 = 1_000_000;
  it("does not lock after a short trip away", () => {
    expect(locksOnReturn(t0, t0 + LOCK_GRACE_MS - 1)).toBe(false);
  });

  it("locks once the grace period has passed", () => {
    expect(locksOnReturn(t0, t0 + LOCK_GRACE_MS)).toBe(true);
  });

  it("does not lock when the app never left", () => {
    expect(locksOnReturn(null, t0)).toBe(false);
  });
});
