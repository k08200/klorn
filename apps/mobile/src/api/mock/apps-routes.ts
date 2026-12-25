/** Connected apps in the mock (routes/mcp-oauth-grants.ts). */
import type { ConnectedAppWire } from "@klorn/contract";

const DAY = 86_400_000;
const PATH = "/api/mcp-oauth/grants";
const ended = new Set<string>();

function mockApps(now: number): ConnectedAppWire[] {
  const at = (days: number) => new Date(now - days * DAY).toISOString();
  return [
    { id: "app-1", name: "Claude", permission: "read", connectedAt: at(3), lastUsedAt: at(0.1) },
    { id: "app-2", name: "ChatGPT", permission: "read", connectedAt: at(40), lastUsedAt: null },
  ];
}

export function mockAppsRoute(
  pathname: string,
  method: string,
  scenario: string,
  now: number,
): { status: number; body: unknown } | null {
  if (!pathname.startsWith(PATH)) return null;
  if (scenario === "featuresOff" || scenario === "flagsOff") {
    const message = `Route ${method}:${pathname} not found`;
    return { status: 404, body: { message, error: "Not Found", statusCode: 404 } };
  }
  if (method === "DELETE") {
    if (scenario === "appsDown") return { status: 503, body: { error: "Service Unavailable" } };
    ended.add(decodeURIComponent(pathname.slice(PATH.length + 1)));
    return { status: 200, body: { disconnected: true } };
  }
  const apps = scenario === "empty" ? [] : mockApps(now).filter((a) => !ended.has(a.id));
  return { status: 200, body: { apps } };
}
