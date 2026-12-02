/**
 * Settings → Integrations → Connected apps (step A7 PR 5): the pure half. The
 * list says who can read the user's mail, so it is parsed strictly: an answer
 * it cannot read is an error, never an empty list. No React, so the api vitest
 * suite pins it (packages/api/src/__tests__/web-connected-apps.test.ts).
 */

import type { ConnectedAppsResponse, ConnectedAppWire } from "@klorn/contract";

export const CONNECTED_APPS_PATH = "/api/mcp-oauth/grants";

export const appPath = (id: string) => `${CONNECTED_APPS_PATH}/${encodeURIComponent(id)}`;
export const appActivityPath = (id: string) => `${appPath(id)}/activity`;

export interface ConnectedAppsView {
  readonly apps: readonly ConnectedAppWire[];
  /** What an app changed is recorded only while the server's write tools are on. */
  readonly showActivity: boolean;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isDate = (value: unknown): value is string =>
  isText(value) && !Number.isNaN(Date.parse(value));

function parseApp(raw: unknown): ConnectedAppWire | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, name, permission, connectedAt, lastUsedAt } = raw as Record<
    keyof ConnectedAppWire,
    unknown
  >;
  if (!isText(id) || !isText(name) || !isDate(connectedAt)) return null;
  if (permission !== "read" && permission !== "read_write") return null;
  if (lastUsedAt !== null && !isDate(lastUsedAt)) return null;
  return { id, name, permission, connectedAt, lastUsedAt };
}

/** Null unless every app in the answer can be read. */
export function parseConnectedApps(raw: unknown): ConnectedAppsView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { apps, writeToolsAvailable } = raw as Record<keyof ConnectedAppsResponse, unknown>;
  if (!Array.isArray(apps)) return null;
  const parsed = apps.map(parseApp);
  const readable = parsed.filter((app) => app !== null);
  if (readable.length !== parsed.length) return null;
  return { apps: readable, showActivity: writeToolsAvailable === true };
}

/**
 * Whether MCP OAuth is off on the server, from an apiFetch failure
 * (`API <status>: <body>`). Only a dark route's answer counts: Fastify's own
 * 404 for a route that does not exist. Any other failure, another 404 included
 * (the API's own, a proxy's page), says nothing about what is connected, so it
 * must not hide the section.
 */
export function isConnectedAppsOff(err: unknown): boolean {
  if (!(err instanceof Error) || !err.message.startsWith("API 404:")) return false;
  try {
    const body = JSON.parse(err.message.slice("API 404:".length)) as Record<string, unknown>;
    return body.statusCode === 404 && body.error === "Not Found" && body.code === undefined;
  } catch {
    return false;
  }
}

/** The view after the server confirmed that the app is disconnected. */
export function withoutApp(view: ConnectedAppsView, id: string): ConnectedAppsView {
  return { ...view, apps: view.apps.filter((app) => app.id !== id) };
}
