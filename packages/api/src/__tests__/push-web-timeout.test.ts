import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Mirrors push-fanout.test.ts: collaborators of push.ts are mocked so the
// module graph never opens a real DB connection; web-push is mocked so we can
// observe the options passed to sendNotification on every attempt.
const mocks = vi.hoisted(() => ({
  pushSubscriptionFindMany: vi.fn(),
  pushSubscriptionUpdate: vi.fn(async () => ({ failureCount: 1 })),
  pushSubscriptionDelete: vi.fn(async () => ({})),
  createPushDeliveryAttempt: vi.fn(async () => "delivery-id"),
  createSkippedPushDelivery: vi.fn(async () => {}),
  markPushAccepted: vi.fn(async () => {}),
  markPushFailed: vi.fn(async () => {}),
  webPushSend: vi.fn(async () => ({})),
}));

vi.mock("../db.js", () => ({
  prisma: {
    pushSubscription: {
      findMany: mocks.pushSubscriptionFindMany,
      update: mocks.pushSubscriptionUpdate,
      delete: mocks.pushSubscriptionDelete,
    },
    pushDeliveryLog: { findFirst: vi.fn(async () => null) },
  },
}));
vi.mock("../notify/push-delivery.js", () => ({
  createPushDeliveryAttempt: mocks.createPushDeliveryAttempt,
  createSkippedPushDelivery: mocks.createSkippedPushDelivery,
  markPushAccepted: mocks.markPushAccepted,
  markPushFailed: mocks.markPushFailed,
}));
vi.mock("../notify/notification-policy.js", () => ({
  notificationSuppressionReason: vi.fn(() => null),
}));
vi.mock("../notify/notification-prefs.js", () => ({
  evaluateNotificationGate: vi.fn(async () => ({ allowed: true as const })),
}));
vi.mock("../notify/push-rate-limit.js", () => ({
  recordPushAttempt: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../notify/is-safe-push-endpoint.js", () => ({
  isSafePushEndpoint: vi.fn(() => true),
}));
vi.mock("../notify/push-origin-allowlist.js", () => ({
  isAllowedPushOrigin: vi.fn(() => true),
}));
vi.mock("../notify/telegram-notify.js", () => ({
  sendTelegramForPush: vi.fn(async () => "sent"),
}));
vi.mock("../notify/push-device.js", () => ({
  sendDevicePush: vi.fn(async () => ({ status: "skipped" })),
}));
vi.mock("../notify/push-apns.js", () => ({
  sendApnsPush: vi.fn(async () => ({ status: "skipped" })),
}));
vi.mock("web-push", () => ({
  setVapidDetails: vi.fn(),
  sendNotification: mocks.webPushSend,
}));

const USER_ID = "user-1";
const PAYLOAD = { title: "Urgent mail", body: "Reply needed", url: "/briefing" };

function subscription(id: string) {
  return {
    id,
    endpoint: `https://push.example.com/${id}`,
    p256dh: "p256dh-key",
    auth: "auth-key",
    origin: "http://localhost:8001",
    failureCount: 0,
  };
}

// biome-ignore lint/suspicious/noExplicitAny: late-bound dynamic import
let sendPushNotification: any;

beforeAll(async () => {
  process.env.VAPID_PUBLIC_KEY = "test-public-key";
  process.env.VAPID_PRIVATE_KEY = "test-private-key";
  ({ sendPushNotification } = await import("../notify/push.js"));
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.webPushSend.mockResolvedValue({});
  mocks.pushSubscriptionUpdate.mockResolvedValue({ failureCount: 1 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("sendPushNotification — web-push request timeout", () => {
  it("passes a positive numeric timeout on every attempt", async () => {
    mocks.pushSubscriptionFindMany.mockResolvedValue([subscription("a")]);
    // Transient 503 on the first attempt forces a retry, so we can check the
    // timeout is set on both the initial send and the retry.
    mocks.webPushSend
      .mockRejectedValueOnce(Object.assign(new Error("blip"), { statusCode: 503 }))
      .mockResolvedValueOnce({});

    vi.useFakeTimers();
    const promise = sendPushNotification(USER_ID, PAYLOAD, "email_urgent");
    await vi.runAllTimersAsync();
    await promise;
    vi.useRealTimers();

    expect(mocks.webPushSend).toHaveBeenCalledTimes(2);
    for (const call of mocks.webPushSend.mock.calls) {
      const options = call[2];
      expect(typeof options.timeout).toBe("number");
      expect(options.timeout).toBeGreaterThan(0);
    }
  });

  it("retries a timeout-style network error, then marks the delivery failed after the last attempt", async () => {
    mocks.pushSubscriptionFindMany.mockResolvedValue([subscription("a")]);
    // web-push reports a socket timeout as a plain Error with no statusCode.
    mocks.webPushSend.mockRejectedValue(new Error("Socket timeout"));

    vi.useFakeTimers();
    const promise = sendPushNotification(USER_ID, PAYLOAD, "email_urgent");
    await vi.runAllTimersAsync();
    const result = await promise;
    vi.useRealTimers();

    // 1 initial attempt + 2 retries.
    expect(mocks.webPushSend).toHaveBeenCalledTimes(3);
    expect(result.failed).toBe(1);
    expect(result.accepted).toBe(0);
    expect(mocks.markPushAccepted).not.toHaveBeenCalled();
    expect(mocks.markPushFailed).toHaveBeenCalledTimes(1);
  });
});
