/**
 * The app over Capacitor's real Android bridge script, with a stand-in for the
 * phone behind it: which native calls actually leave the web layer. The other
 * specs run as a browser, where every native path is switched off.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const android = dirname(createRequire(import.meta.url).resolve("@capacitor/android/package.json"));
const BRIDGE = readFileSync(join(android, "capacitor/src/main/assets/native-bridge.js"), "utf8");

/** Runs in the page before the app: the plugin list and the phone's answers. */
function phone() {
  const plugin = (name: string, ...methods: string[]) => ({
    name,
    methods: [
      { name: "addListener", rtype: "callback" },
      { name: "removeListener", rtype: "none" },
      ...methods.map((m) => ({ name: m, rtype: "promise" })),
    ],
  });
  const w = window as unknown as Record<string, unknown>;
  w.Capacitor = {
    PluginHeaders: [
      plugin("Preferences", "get", "set", "remove"),
      plugin("SecureStorage", "internalGetItem", "internalSetItem", "internalRemoveItem"),
      plugin("App", "getState", "getLaunchUrl"),
      plugin("PushNotifications", "checkPermissions", "requestPermissions", "register"),
      plugin("KlornPush", "available"),
      plugin("LocalNotifications", "checkPermissions", "createChannel", "registerActionTypes"),
      plugin("Keyboard"),
      plugin("SystemBars", "setStyle"),
      plugin("SplashScreen", "hide"),
    ],
  };
  const calls: string[] = [];
  w.__nativeCalls = calls;
  const prefs = new Map<string, string>();
  let receive = "prompt";
  const answers: Record<string, (o: { key: string; value: string }) => unknown> = {
    "Preferences.get": (o) => ({ value: prefs.get(o.key) ?? null }),
    "Preferences.set": (o) => void prefs.set(o.key, o.value),
    "Preferences.remove": (o) => void prefs.delete(o.key),
    "SecureStorage.internalGetItem": () => ({ data: null }),
    "App.getState": () => ({ isActive: true }),
    "KlornPush.available": () => ({ available: true }),
    "PushNotifications.checkPermissions": () => ({ receive }),
    "PushNotifications.requestPermissions": () => {
      receive = "granted";
      return { receive };
    },
    "LocalNotifications.checkPermissions": () => ({ display: receive }),
  };
  w.androidBridge = {
    onmessage: (_: { data: string }) => {},
    postMessage(json: string) {
      const call = JSON.parse(json);
      const name = `${call.pluginId}.${call.methodName}`;
      calls.push(name);
      if (call.methodName === "addListener") return;
      const data = answers[name]?.(call.options) ?? {};
      const { callbackId, pluginId, methodName } = call;
      const reply = { callbackId, pluginId, methodName, save: false, success: true, data };
      const bridge = w.androidBridge as { onmessage(e: { data: string }): void };
      setTimeout(() => bridge.onmessage({ data: JSON.stringify(reply) }), 0);
    },
  };
}

const nativeCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __nativeCalls: string[] }).__nativeCalls);

test("turning notifications on registers the phone for push", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(phone);
  await page.addInitScript({ content: BRIDGE });
  await page.goto("/today");
  await page.getByRole("button", { name: "알림 켜기" }).click();
  await expect.poll(() => nativeCalls(page)).toContain("PushNotifications.register");
  const calls = await nativeCalls(page);
  expect(calls).toContain("PushNotifications.requestPermissions");
  expect(calls.filter((c) => c === "LocalNotifications.createChannel")).not.toHaveLength(0);
  expect(errors).toEqual([]);
});
