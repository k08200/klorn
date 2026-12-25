import type { ConnectedAppsResponse } from "@klorn/contract";
import { expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { appsOff, readApps } from "./apps-model";

const app = {
  id: "1",
  name: "Claude",
  permission: "read",
  connectedAt: "2026-12-01T00:00:00.000Z",
  lastUsedAt: null,
} as const;

it("reads the list, and never turns an unreadable answer into 'no apps'", () => {
  expect(readApps({ apps: [app] })).toEqual([app]);
  expect(readApps({ apps: [] })).toEqual([]);
  for (const bad of [null, {}, { apps: [{ ...app, permission: "admin" }] }, { apps: [null] }]) {
    expect(() => readApps(bad as unknown as ConnectedAppsResponse)).toThrow();
  }
});

it("takes only a missing route for 'off'", () => {
  const http = (status: number, message: string | null, code: string | null = null) =>
    appsOff(new ApiError("http", status, "", message, code));
  expect(http(404, "Not Found")).toBe(true);
  expect(http(404, "Connected app not found", "APP_NOT_FOUND")).toBe(false);
  expect(http(404, null)).toBe(false);
  expect(http(500, "Not Found")).toBe(false);
  expect(appsOff(new ApiError("network", 0, "", null))).toBe(false);
});
