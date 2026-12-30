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
      plugin("BiometricAuthNative", "checkBiometry", "internalAuthenticate"),
      plugin("KlornClipboard", "copySecret"),
    ],
  };
  const calls: string[] = [];
  w.__nativeCalls = calls;
  const prefs = new Map<string, string>();
  let receive = "prompt";
  // What a test sets and reads: the lock, what reached the clipboard, and a
  // call the phone leaves unanswered until __answer().
  const device = {
    lock: false,
    unlocks: false,
    copied: [] as unknown[],
    silent: "",
    losesFirst: false,
  };
  w.__device = device;
  const held: Array<() => void> = [];
  w.__answer = () => {
    device.silent = "";
    for (const send of held.splice(0)) send();
  };
  const listeners = new Map<string, { callbackId: string; pluginId: string }>();
  w.__emit = (event: string, data: unknown) => {
    const to = listeners.get(event);
    if (!to) return false;
    const message = { ...to, methodName: "addListener", save: true, success: true, data };
    const bridge = w.androidBridge as { onmessage(e: { data: string }): void };
    bridge.onmessage({ data: JSON.stringify(message) });
    return true;
  };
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
    "BiometricAuthNative.checkBiometry": () => ({
      isAvailable: device.lock,
      deviceIsSecure: device.lock,
      biometryType: 3,
      biometryTypes: [3],
      reason: "",
      code: "",
    }),
    "KlornClipboard.copySecret": (o) => void device.copied.push(o),
  };
  w.androidBridge = {
    onmessage: (_: { data: string }) => {},
    postMessage(json: string) {
      const call = JSON.parse(json);
      const name = `${call.pluginId}.${call.methodName}`;
      calls.push(name);
      if (call.methodName === "addListener") {
        const { callbackId, pluginId } = call;
        listeners.set(call.options.eventName, { callbackId, pluginId });
        return;
      }
      if (name === "BiometricAuthNative.internalAuthenticate" && !device.unlocks) {
        const { callbackId, pluginId, methodName } = call;
        const error = { code: "userCancel", message: "canceled" };
        const no = { callbackId, pluginId, methodName, save: false, success: false, error };
        const bridge = w.androidBridge as { onmessage(e: { data: string }): void };
        setTimeout(() => bridge.onmessage({ data: JSON.stringify(no) }), 0);
        return;
      }
      const data = answers[name]?.(call.options) ?? {};
      const { callbackId, pluginId, methodName } = call;
      const reply = { callbackId, pluginId, methodName, save: false, success: true, data };
      const bridge = w.androidBridge as { onmessage(e: { data: string }): void };
      const send = () => bridge.onmessage({ data: JSON.stringify(reply) });
      const first = device.losesFirst;
      device.losesFirst = false;
      if (first) return;
      if (name === device.silent) held.push(send);
      else setTimeout(send, 0);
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

/** The app on the stand-in phone, notifications already answered. */
async function onPhone(
  page: Page,
  options: { lock?: boolean; silent?: string; losesFirst?: boolean } = {},
) {
  await page.addInitScript(phone);
  await page.addInitScript(
    (set) => {
      Object.assign((window as unknown as { __device: object }).__device, set);
    },
    {
      lock: options.lock === true,
      silent: options.silent ?? "",
      losesFirst: options.losesFirst === true,
    },
  );
  await page.addInitScript({ content: BRIDGE });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/today");
}

/** What the plugin reports; retried until the app listens. */
const emit = (page: Page, event: string, data: unknown) =>
  expect
    .poll(() =>
      page.evaluate(
        ([e, d]) => (window as unknown as { __emit(e: unknown, d: unknown): boolean }).__emit(e, d),
        [event, data],
      ),
    )
    .toBe(true);

/** The Copy code button of a notification Klorn's native service posted. */
const tapCopy = (page: Page, emailId: string) =>
  emit(page, "pushNotificationActionPerformed", {
    actionId: "tap",
    notification: {
      id: "m1",
      data: { emailId, route: `/mail/${emailId}`, klornAction: "KLORN_COPY_CODE" },
    },
  });

const copied = (page: Page) =>
  page.evaluate(() => (window as unknown as { __device: { copied: unknown[] } }).__device.copied);
const codeReads = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __klornHubMock: { codeReads: string[] } }).__klornHubMock.codeReads,
  );

test("Copy code on a notification puts the mail's code on the clipboard for a minute", async ({
  page,
}) => {
  const logs: string[] = [];
  page.on("console", (m) => logs.push(m.text()));
  await onPhone(page);
  await page.getByRole("button", { name: "나중에" }).click();
  await tapCopy(page, "email-att-push-1");
  await expect(page.getByText("인증번호를 복사했어요.")).toBeVisible();
  expect(await copied(page)).toEqual([{ text: "482913", seconds: 60 }]);
  expect(await codeReads(page)).toEqual(["email-att-push-1"]);
  // The code itself is nowhere a person, a log or a link could show it.
  await expect(page.locator("body")).not.toContainText("482913");
  expect(page.url()).not.toContain("482913");
  expect(logs.join("\n")).not.toContain("482913");
});

test("Copy code for a code that is gone copies nothing and opens the mail", async ({ page }) => {
  await onPhone(page);
  await page.getByRole("button", { name: "나중에" }).click();
  await tapCopy(page, "email-att-meeting-1");
  await expect(page.getByText("이 인증번호는 이제 복사할 수 없어요.")).toBeVisible();
  await expect(page).toHaveURL(/\/mail\/email-att-meeting-1/);
  expect(await copied(page)).toEqual([]);
});

test("Copy code on a locked app waits for the unlock", async ({ page }) => {
  await onPhone(page, { lock: true });
  await expect(page.getByRole("dialog", { name: "Klorn이 잠겨 있어요" })).toBeVisible();
  await tapCopy(page, "email-att-push-1");
  await page.waitForTimeout(500);
  expect(await codeReads(page)).toEqual([]);
  expect(await copied(page)).toEqual([]);
  await page.evaluate(() => {
    (window as unknown as { __device: { unlocks: boolean } }).__device.unlocks = true;
  });
  await page.getByRole("button", { name: /^잠금 해제/ }).click();
  await expect.poll(() => copied(page)).toEqual([{ text: "482913", seconds: 60 }]);
  expect(await codeReads(page)).toEqual(["email-att-push-1"]);
});

test("the in-app banner offers Copy code while the code lives", async ({ page }) => {
  await onPhone(page);
  await page.getByRole("button", { name: "나중에" }).click();
  const push = (codeExpiresAt: string) => ({
    id: "m2",
    title: "Klorn",
    body: "인증번호가 도착했어요",
    data: { emailId: "email-att-push-1", route: "/mail/email-att-push-1", codeExpiresAt },
  });
  const button = page.getByRole("button", { name: "번호 복사" });
  await emit(page, "pushNotificationReceived", push(new Date(Date.now() - 1000).toISOString()));
  await expect(page.getByText("인증번호가 도착했어요")).toBeVisible();
  await expect(button).toHaveCount(0);

  await emit(page, "pushNotificationReceived", push(new Date(Date.now() + 300_000).toISOString()));
  const box = await button.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  if (process.env.KLORN_SHOTS_DIR) {
    await page.screenshot({ path: `${process.env.KLORN_SHOTS_DIR}/copy-code-banner.png` });
  }
  await button.click();
  await expect(page.getByText("인증번호를 복사했어요.")).toBeVisible();
  await expect(button).toHaveCount(0);
  expect(await copied(page)).toEqual([{ text: "482913", seconds: 60 }]);
});

const trouble = (page: Page) => page.getByRole("heading", { name: "Klorn을 열지 못했어요" });
const LATE = { timeout: 15_000 };

for (const silent of ["Preferences.get", "SecureStorage.internalGetItem"]) {
  test(`no answer to ${silent} at the start ends in words, not an empty screen`, async ({
    page,
  }) => {
    await onPhone(page, { silent });
    await expect(trouble(page)).toBeVisible(LATE);
    const retry = page.getByRole("button", { name: "다시 시도" });
    expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    if (process.env.KLORN_SHOTS_DIR) {
      await page.screenshot({ path: `${process.env.KLORN_SHOTS_DIR}/start-trouble.png` });
    }
    // A late answer goes on by itself.
    await page.evaluate(() => (window as unknown as { __answer(): void }).__answer());
    await expect(page.getByRole("navigation").first()).toBeVisible();
    await expect(trouble(page)).toHaveCount(0);
  });
}

test("the answer to the first call of a page may be lost: the app opens all the same", async ({
  page,
}) => {
  await onPhone(page, { losesFirst: true });
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await expect(trouble(page)).toHaveCount(0);
});

test("no answer about the lock says so and keeps the app closed", async ({ page }) => {
  await onPhone(page, { lock: true, silent: "BiometricAuthNative.checkBiometry" });
  await expect(trouble(page)).toBeVisible(LATE);
  await expect(page.locator(".app-lock-content")).toHaveAttribute("inert", "");
  await page.evaluate(() => (window as unknown as { __answer(): void }).__answer());
  await expect(page.getByRole("dialog", { name: "Klorn이 잠겨 있어요" })).toBeVisible();
});

test("a file that does not load at the start can be tried again", async ({ page }) => {
  let failed = false;
  await page.route("**/assets/transport-*.js", (route) => {
    if (failed) return route.continue();
    failed = true;
    return route.abort();
  });
  await page.goto("/today");
  await expect(trouble(page)).toBeVisible();
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(page.getByRole("navigation").first()).toBeVisible();
});
