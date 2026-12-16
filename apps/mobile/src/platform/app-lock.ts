/**
 * App lock (stage 3): Face ID / Touch ID / fingerprint, falling back to the
 * device passcode. Native only — @aparajita/capacitor-biometric-auth is
 * loaded on first use. A browser has no lock, except the e2e test double: an
 * init script may set `window.__klornBiometry` and this module drives it
 * exactly like the plugin.
 *
 * The preference is a device setting (kv), on by default wherever the device
 * can lock at all. It never touches the session token: the lock is a screen
 * over the signed-in app, not a second sign-in.
 */
import { App } from "@capacitor/app";
import { kv } from "./kv";
import { hasPlugin, isNative } from "./native";

export type LockMethod = "faceId" | "touchId" | "fingerprint" | "face" | "iris" | "passcode";

export interface LockSupport {
  /** The device can lock: biometry enrolled, or at least a passcode set. */
  available: boolean;
  method: LockMethod;
}

export type UnlockResult = "ok" | "cancel" | "failed" | "unavailable";

export interface UnlockCopy {
  /** Why the app asks (iOS shows it under Face ID; Android's subtitle). */
  reason: string;
  /** Android's prompt title. */
  title: string;
  cancel: string;
}

/** The e2e double's shape (window.__klornBiometry). */
export interface BiometryDouble {
  available: boolean;
  method?: LockMethod;
  /** What the next prompt answers. */
  answer: "ok" | "cancel" | "failed";
  /** Incremented on every prompt, so a test can count them. */
  prompts?: number;
}

const PREF_KEY = "klorn.appLock";

const UNSUPPORTED: LockSupport = { available: false, method: "passcode" };

type BiometryModule = typeof import("@aparajita/capacitor-biometric-auth");
let loaded: Promise<BiometryModule | null> | null = null;

function plugin(): Promise<BiometryModule | null> {
  if (!isNative() || !hasPlugin("BiometricAuthNative")) return Promise.resolve(null);
  loaded ??= import("@aparajita/capacitor-biometric-auth").catch(() => null);
  return loaded;
}

function double(): BiometryDouble | null {
  if (isNative() || typeof window === "undefined") return null;
  return (window as unknown as { __klornBiometry?: BiometryDouble }).__klornBiometry ?? null;
}

/** Maps the plugin's BiometryType enum (numeric) to our method names. */
export function methodOf(biometryType: number, hasBiometry: boolean): LockMethod {
  if (!hasBiometry) return "passcode";
  switch (biometryType) {
    case 1:
      return "touchId";
    case 2:
      return "faceId";
    case 3:
      return "fingerprint";
    case 4:
      return "face";
    case 5:
      return "iris";
    default:
      return "passcode";
  }
}

/** Whether this runtime could lock at all (native, or the e2e double) — known without asking. */
export function mayLock(): boolean {
  return isNative() || double() !== null;
}

export async function lockSupport(): Promise<LockSupport> {
  const fake = double();
  if (fake) return { available: fake.available, method: fake.method ?? "faceId" };
  const m = await plugin();
  if (!m) return UNSUPPORTED;
  try {
    const r = await m.BiometricAuth.checkBiometry();
    return {
      available: r.isAvailable || r.deviceIsSecure,
      method: methodOf(r.biometryType, r.isAvailable),
    };
  } catch {
    return UNSUPPORTED;
  }
}

/** Cancels map to "cancel" (stay locked, no error); everything else that fails is "failed". */
export function unlockResultOf(code: string | undefined): UnlockResult {
  switch (code) {
    case "userCancel":
    case "appCancel":
    case "systemCancel":
      return "cancel";
    case "biometryNotAvailable":
    case "noDeviceCredential":
    case "passcodeNotSet":
      return "unavailable";
    default:
      return "failed";
  }
}

export async function unlock(copy: UnlockCopy): Promise<UnlockResult> {
  const fake = double();
  if (fake) {
    fake.prompts = (fake.prompts ?? 0) + 1;
    return fake.available ? fake.answer : "unavailable";
  }
  const m = await plugin();
  if (!m) return "unavailable";
  try {
    await m.BiometricAuth.authenticate({
      reason: copy.reason,
      cancelTitle: copy.cancel,
      allowDeviceCredential: true,
      androidTitle: copy.title,
      androidSubtitle: copy.reason,
      androidConfirmationRequired: false,
    });
    return "ok";
  } catch (e) {
    return unlockResultOf((e as { code?: string } | null)?.code);
  }
}

/** On unless the person turned it off on this device. */
export async function lockPreference(): Promise<boolean> {
  return (await kv.getItem(PREF_KEY)) !== "off";
}

export async function setLockPreference(on: boolean): Promise<void> {
  await kv.setItem(PREF_KEY, on ? "on" : "off");
}

/**
 * Foreground / background. Native: @capacitor/app's appStateChange (inactive
 * covers the app switcher too); browser: visibilitychange. Returns an
 * unsubscribe.
 */
export function onForegroundChange(listener: (active: boolean) => void): () => void {
  if (isNative() && hasPlugin("App")) {
    const handle = App.addListener("appStateChange", (s) => listener(s.isActive));
    return () => {
      void handle.then((h) => h.remove());
    };
  }
  const onVisibility = () => listener(document.visibilityState === "visible");
  document.addEventListener("visibilitychange", onVisibility);
  return () => document.removeEventListener("visibilitychange", onVisibility);
}
