/**
 * A checklist notification in the service worker (packages/web/public/sw.js), run in
 * a sandbox with a stub `self`: Done / In 1 hour / Tomorrow where the browser has
 * room, each sent with the item's token to the API origin only, and the item opened
 * whenever that cannot be done.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SW_SOURCE = readFileSync(resolve(__dirname, "../../../web/public/sw.js"), "utf8");
const API = "https://api.klorn.ai";
const ITEM_URL = "/today/checklist?item=t1";
const TASK = {
  title: "Send the quote",
  body: "3:00 PM, time to do this",
  url: ITEM_URL,
  taskActions: [
    { action: "task-done", title: "Done" },
    { action: "task-hour", title: "In 1 hour" },
    { action: "task-tomorrow", title: "Tomorrow" },
  ],
  taskUrl: `${API}/api/notifications/push/task`,
  taskToken: "task-token",
};

function load(opts: { maxActions?: number; status?: number } = {}) {
  const handlers = new Map<string, (event: unknown) => void>();
  const showNotification = vi.fn(async (..._args: unknown[]) => {});
  const openWindow = vi.fn(async () => null);
  const postMessage = vi.fn();
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => ({
    ok: (opts.status ?? 200) < 300,
  }));
  const cache = {
    match: async () => new Response(`${API}/api/notifications/push/rotate`),
    put: async () => {},
  };
  runInNewContext(SW_SOURCE, {
    self: {
      addEventListener: (type: string, fn: (event: unknown) => void) => handlers.set(type, fn),
      location: { origin: "https://app.klorn.ai" },
      registration: { showNotification },
      Notification: opts.maxActions === undefined ? undefined : { maxActions: opts.maxActions },
      clients: {
        matchAll: async () => [{ url: "https://app.klorn.ai/mail", postMessage }],
        openWindow,
      },
    },
    caches: { open: async () => cache },
    fetch,
    console: { log() {}, warn() {}, error() {} },
    URL,
    Response,
  });
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const pending: Promise<unknown>[] = [];
    handlers.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => pending.push(p) });
    await Promise.all(pending);
  };
  const show = async (payload: unknown) => {
    await dispatch("push", { data: { text: () => JSON.stringify(payload) } });
    return showNotification.mock.calls[0][1] as { actions?: { action: string }[]; data: unknown };
  };
  const tap = async (payload: unknown, action: string) => {
    const { data } = await show(payload);
    postMessage.mockClear();
    await dispatch("notificationclick", { notification: { data, close() {} }, action });
  };
  return { show, tap, fetch, openWindow, postMessage };
}

describe("sw.js: a checklist item that is due", () => {
  it.each([
    [undefined, 2],
    [2, 2],
    [3, 3],
    [8, 3],
  ])("with room for %s buttons shows %i, Done first", async (maxActions, shown) => {
    const { actions } = await load({ maxActions }).show(TASK);
    expect(actions?.map((a) => a.action)).toEqual(
      ["task-done", "task-hour", "task-tomorrow"].slice(0, shown),
    );
  });

  it.each([
    "task-done",
    "task-hour",
    "task-tomorrow",
  ])("%s is done in the background and open tabs are told", async (action) => {
    const sw = load();
    await sw.tap(TASK, action);
    expect(sw.fetch).toHaveBeenCalledTimes(1);
    expect(sw.fetch.mock.calls[0][0]).toBe(TASK.taskUrl);
    expect(JSON.parse(sw.fetch.mock.calls[0][1].body)).toEqual({ token: "task-token", action });
    expect(sw.openWindow).not.toHaveBeenCalled();
    expect(sw.postMessage).toHaveBeenCalledWith({ type: "conversations-updated" });
  });

  it("a tap on the notification opens that item", async () => {
    const sw = load();
    await sw.tap(TASK, "");
    expect(sw.openWindow).toHaveBeenCalledWith(ITEM_URL);
    expect(sw.fetch).not.toHaveBeenCalled();
  });

  it("opens the item when the button is refused, and never sends the token elsewhere", async () => {
    const refused = load({ status: 404 });
    await refused.tap(TASK, "task-done");
    expect(refused.openWindow).toHaveBeenCalledWith(ITEM_URL);
    const foreign = load();
    await foreign.tap({ ...TASK, taskUrl: "https://evil.example/x" }, "task-done");
    expect(foreign.fetch).not.toHaveBeenCalled();
    expect(foreign.openWindow).toHaveBeenCalledWith(ITEM_URL);
  });
});
