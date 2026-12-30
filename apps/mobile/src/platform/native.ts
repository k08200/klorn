import { Capacitor } from "@capacitor/core";

/** True inside the Capacitor iOS / Android shell; false in a browser. */
export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export type PlatformName = "ios" | "android" | "web";

export function platformName(): PlatformName {
  const p = Capacitor.getPlatform();
  return p === "ios" || p === "android" ? p : "web";
}

/** Whether a native plugin is actually present in this build. */
export function hasPlugin(name: string): boolean {
  return Capacitor.isPluginAvailable(name);
}

/**
 * Must be the page's first native call. Capacitor on Android answers through the
 * page that called last, and notes the new page only after it has handed over the
 * new page's first call (MessageHandler.java): after a reload a quick answer to
 * that call goes to the old page and is lost. So the first call is one that nobody
 * waits for; every later one is answered here.
 */
export function openBridge(): void {
  if (platformName() !== "android") return;
  const bridge = Capacitor as unknown as {
    nativePromise?: (plugin: string, method: string, options: object) => Promise<unknown>;
  };
  void bridge.nativePromise?.("App", "getInfo", {}).catch(() => {});
}
