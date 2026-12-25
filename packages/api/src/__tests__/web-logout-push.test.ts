import { afterEach, expect, it, vi } from "vitest";
import { revokeServerSession } from "../../../web/src/lib/logout-cleanup.js";

afterEach(() => vi.unstubAllGlobals());

it("signing out names this browser's push subscription, so its alerts end too", () => {
  const stored = new Map([["klorn_push_device_id", "browser-a"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  revokeServerSession("token-1");
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(url).toMatch(/\/api\/auth\/logout$/);
  expect(JSON.parse(String(init?.body))).toEqual({ pushDeviceId: "browser-a" });
  expect(init?.headers).toMatchObject({ Authorization: "Bearer token-1" });
});
