/** Connected apps (routes/mcp-oauth-grants.ts): who else can read the user's mail. */
import type { ConnectedAppsResponse, ConnectedAppWire } from "@klorn/contract";
import { isApiError } from "../../api/client";

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isDate = (v: unknown): v is string => isText(v) && !Number.isNaN(Date.parse(v));

function isApp(raw: unknown): raw is ConnectedAppWire {
  if (typeof raw !== "object" || raw === null) return false;
  const app = raw as Record<keyof ConnectedAppWire, unknown>;
  return (
    isText(app.id) &&
    isText(app.name) &&
    (app.permission === "read" || app.permission === "read_write") &&
    isDate(app.connectedAt) &&
    (app.lastUsedAt === null || isDate(app.lastUsedAt))
  );
}

/** Throws on an answer it cannot read: "no apps" is never said on a guess. */
export function readApps(raw: ConnectedAppsResponse): ConnectedAppWire[] {
  const apps: unknown = (raw as Partial<ConnectedAppsResponse> | null)?.apps;
  if (!Array.isArray(apps) || !apps.every(isApp)) throw new Error("unreadable connected apps");
  return apps;
}

/** The server has no connected apps at all: its own 404 for a route that does not exist. */
export function appsOff(err: unknown): boolean {
  return (
    isApiError(err) &&
    err.status === 404 &&
    err.serverCode === null &&
    err.serverMessage === "Not Found"
  );
}
