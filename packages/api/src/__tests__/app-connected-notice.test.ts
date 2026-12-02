/**
 * The notice that an app was connected through MCP OAuth (step A7 PR 5). With
 * the connected-apps list it is the backstop for a consent link someone else
 * sent the user, so it reaches the bell, open clients and their devices. It
 * never fails what it reports.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
const pushNotification = vi.hoisted(() => vi.fn());
const sendPushNotification = vi.hoisted(() => vi.fn());
const language = vi.hoisted(() => vi.fn());
const logDbFailure = vi.hoisted(() => vi.fn());
const captureDbFailure = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => ({ prisma: { notification: { create } } }));
vi.mock("../websocket.js", () => ({ pushNotification }));
vi.mock("../notify/push.js", () => ({ sendPushNotification }));
vi.mock("../notify/notification-strings.js", () => ({ getUserNotificationLanguage: language }));
vi.mock("../report-db-failure.js", () => ({ captureDbFailure, logDbFailure }));

import {
  APP_CONNECTED_COPY,
  CONNECTED_APPS_LINK,
  noteAppConnected,
} from "../notify/app-connected-notice.js";
import { notificationSuppressionReason } from "../notify/notification-policy.js";
import { DataWipeFenceError } from "../privacy/data-wipe-fence-error.js";

const CREATED = new Date("2026-12-02T00:00:00.000Z");
const APP = { userId: "u1", grantId: "g1", name: "ChatGPT", permission: "read" } as const;

/** The device push is not awaited. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  create.mockResolvedValue({ id: "n1", createdAt: CREATED });
  language.mockResolvedValue("en");
  sendPushNotification.mockResolvedValue({});
});

describe("noteAppConnected", () => {
  it("reaches the bell, open clients and the user's devices, once per connection", async () => {
    await noteAppConnected(APP);
    await settle();
    const title = "ChatGPT is now connected to Klorn";
    const message = APP_CONNECTED_COPY.en.body(false);
    expect(create).toHaveBeenCalledExactlyOnceWith({
      data: {
        userId: "u1",
        type: "security",
        dedupeKey: "mcp-oauth-grant:g1",
        title,
        message,
        link: CONNECTED_APPS_LINK,
      },
      select: { id: true, createdAt: true },
    });
    expect(pushNotification).toHaveBeenCalledExactlyOnceWith("u1", {
      id: "n1",
      type: "security",
      title,
      message,
      createdAt: CREATED.toISOString(),
      link: CONNECTED_APPS_LINK,
    });
    expect(sendPushNotification).toHaveBeenCalledExactlyOnceWith(
      "u1",
      { title, body: message, url: CONNECTED_APPS_LINK, notificationId: "n1" },
      "system",
    );
  });

  it("uses the user's notification language", async () => {
    language.mockResolvedValue("ko");
    await noteAppConnected(APP);
    expect(create.mock.calls[0]?.[0].data.title).toBe("ChatGPT 앱이 Klorn에 연결됐어요");
  });

  it("names write access only when the app has it now", async () => {
    const readOnly = APP_CONNECTED_COPY.en.body(false);
    const readWrite = APP_CONNECTED_COPY.en.body(true);
    expect(readWrite).not.toBe(readOnly);
    const messageFor = async (permission: "read" | "read_write") => {
      create.mockClear();
      await noteAppConnected({ ...APP, permission });
      return create.mock.calls[0]?.[0].data.message;
    };
    expect(await messageFor("read_write")).toBe(readOnly);
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    expect(await messageFor("read")).toBe(readOnly);
    expect(await messageFor("read_write")).toBe(readWrite);
  });

  it("says nothing more when this connection was already announced", async () => {
    create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    await noteAppConnected(APP);
    await settle();
    expect(pushNotification).not.toHaveBeenCalled();
    expect(sendPushNotification).not.toHaveBeenCalled();
    expect(logDbFailure).not.toHaveBeenCalled();
  });

  it.each([
    ["the language lookup", () => language],
    ["the bell row", () => create],
  ])("tries again when %s fails, and tells the user once it works", async (_what, step) => {
    vi.useFakeTimers();
    step().mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
    const done = noteAppConnected(APP);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pushNotification).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
    expect(pushNotification).toHaveBeenCalledTimes(1);
    expect(sendPushNotification).toHaveBeenCalledTimes(1);
    expect(captureDbFailure).not.toHaveBeenCalled();
    expect(logDbFailure).toHaveBeenCalledTimes(2);
  });

  it("reports a notice it could not store, by the grant's id, and never rejects", async () => {
    vi.useFakeTimers();
    create.mockRejectedValue(new Error("down"));
    const done = noteAppConnected(APP);
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(done).resolves.toBeUndefined();
    expect(create).toHaveBeenCalledTimes(3);
    expect(captureDbFailure).toHaveBeenCalledExactlyOnceWith(
      "[MCP-OAUTH] connected-app notice failed",
      expect.any(Error),
      { tags: { scope: "mcp-oauth.connected-notice" }, extra: { grantId: "g1" } },
    );
  });

  it("stops without a retry or a report when the account's data is being wiped", async () => {
    vi.useFakeTimers();
    create.mockRejectedValue(new DataWipeFenceError());
    const done = noteAppConnected(APP);
    await vi.advanceTimersByTimeAsync(31_000);
    await done;
    expect(create).toHaveBeenCalledTimes(1);
    expect(captureDbFailure).not.toHaveBeenCalled();
    expect(logDbFailure).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the live update",
      () =>
        pushNotification.mockImplementation(() => {
          throw new Error("down");
        }),
    ],
    ["the device push", () => sendPushNotification.mockRejectedValue(new Error("down"))],
  ])("keeps the rest when %s fails, and stores no second row", async (_what, fail) => {
    fail();
    await expect(noteAppConnected(APP)).resolves.toBeUndefined();
    await settle();
    expect(create).toHaveBeenCalledTimes(1);
    expect(pushNotification).toHaveBeenCalledTimes(1);
    expect(sendPushNotification).toHaveBeenCalledTimes(1);
    expect(logDbFailure).toHaveBeenCalledTimes(1);
    expect(logDbFailure.mock.calls[0]?.[2]).toEqual({ ids: { grantId: "g1" } });
  });

  it("does not wait for the device push", async () => {
    sendPushNotification.mockReturnValue(new Promise(() => {}));
    await expect(noteAppConnected(APP)).resolves.toBeUndefined();
  });
});

describe("copy", () => {
  const texts = Object.entries(APP_CONNECTED_COPY).flatMap(([lang, copy]) =>
    [false, true].map((write) => ({ lang, title: copy.title("Claude"), body: copy.body(write) })),
  );

  it("ships in en, ko and zh, and names the app", () => {
    expect(Object.keys(APP_CONNECTED_COPY).sort()).toEqual(["en", "ko", "zh"]);
    for (const { title } of texts) expect(title).toContain("Claude");
  });

  it("says where to disconnect it: the web app (a phone push and the Mac app open elsewhere)", () => {
    const where: Record<string, string> = {
      en: "Klorn web app, under Settings → Integrations",
      ko: "Klorn 웹 앱의 설정 → 연동",
      zh: "Klorn 网页版的“设置 → 集成”",
    };
    for (const { lang, body } of texts) expect(body, lang).toContain(where[lang]);
  });

  it("is never taken for a newsletter or a tool result, which would drop the push", () => {
    for (const { title, body } of texts) {
      expect(notificationSuppressionReason({ title, message: body })).toBeNull();
    }
  });
});
