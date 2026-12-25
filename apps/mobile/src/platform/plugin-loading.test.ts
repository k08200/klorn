import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Like a real Capacitor plugin on a phone: every property is a method, `then`
 * included, and one the plugin does not have never settles what awaited it.
 */
const plugin = vi.hoisted(
  () => (methods: Record<string, unknown>) =>
    new Proxy(methods, {
      get: (own, name) => own[name as string] ?? (() => new Promise(() => {})),
    }),
);

const register = vi.hoisted(() => vi.fn(async () => {}));
const pushAvailable = vi.hoisted(() => ({ available: true }));
const createChannel = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("./native", () => ({ isNative: () => true, platformName: () => "android" }));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({ available: async () => pushAvailable }),
}));
vi.mock("./kv", () => ({
  kv: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@capacitor/push-notifications", () => ({
  PushNotifications: plugin({
    checkPermissions: async () => ({ receive: "granted" }),
    addListener: async (event: string, run: (token: { value: string }) => void) => {
      if (event === "registration") setTimeout(() => run({ value: "device-token" }), 0);
      return { remove: async () => {} };
    },
    register,
  }),
}));
vi.mock("@capacitor/local-notifications", () => ({
  LocalNotifications: plugin({ createChannel, registerActionTypes: async () => {} }),
}));
vi.mock("@revenuecat/purchases-capacitor", () => ({
  Purchases: plugin({
    configure: async () => {},
    getOfferings: async () => ({
      current: {
        availablePackages: [
          { packageType: "MONTHLY", product: { priceString: "₩14,000", title: "Klorn Pro" } },
        ],
      },
    }),
  }),
}));

describe("native plugins are reached, not waited on forever", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("push: reads the permission, registers and sends the token", async () => {
    const { enablePush, pushPermission } = await import("./push");
    expect(await pushPermission()).toBe("granted");
    const send = vi.fn(async () => {});
    expect(await enablePush(send, { prompt: false })).toBe("granted");
    expect(register).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("device-token", "android"));
  }, 2000);

  it("push: a sign-out does not keep the next sign-in from registering", async () => {
    const { enablePush, forgetPushToken } = await import("./push");
    const send = vi.fn(async () => {});
    await enablePush(send, { prompt: false });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    // As after a password change: the server is not told, the session is over.
    await forgetPushToken(async () => {});
    await enablePush(send, { prompt: false });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith("device-token", "android");
  }, 2000);

  it("push: never registers in a build without Firebase, which would close the app", async () => {
    pushAvailable.available = false;
    const { enablePush, pushPermission } = await import("./push");
    expect(await pushPermission()).toBe("unsupported");
    expect(await enablePush(async () => {}, { prompt: true })).toBe("unsupported");
    expect(register).not.toHaveBeenCalled();
    pushAvailable.available = true;
  }, 2000);

  it("Android notifications: creates both channels", async () => {
    const { setupAndroidNotifications } = await import("./local-notify");
    const text = "x";
    await setupAndroidNotifications({
      later: text,
      notUrgent: text,
      done: text,
      copyCode: text,
      pushChannel: text,
      pushChannelBody: text,
      otherChannel: text,
    });
    expect(createChannel).toHaveBeenCalledTimes(2);
  }, 2000);

  it("purchases: the store's offer comes back", async () => {
    vi.stubEnv("VITE_REVENUECAT_ANDROID_KEY", "test-key");
    const { currentOffer } = await import("./iap");
    expect((await currentOffer("user-1"))?.priceString).toBe("₩14,000");
    vi.unstubAllEnvs();
  }, 2000);
});
