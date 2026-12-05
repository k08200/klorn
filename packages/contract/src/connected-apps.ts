/**
 * Wire contract for `/api/mcp-oauth/grants`: the apps (Claude, ChatGPT) the
 * user connected through MCP OAuth. While MCP OAuth is off, every route here
 * answers like an unregistered one: a 404 without a `code`.
 */

import type { ApiKeyPermissionWire } from "./api-keys.js";

export interface ConnectedAppWire {
  id: string;
  /** The app's name from the server's allowlist. Connecting it twice lists it twice. */
  name: string;
  /** What it may do now: `read_write` only while the server's write tools are on. */
  permission: ApiKeyPermissionWire;
  connectedAt: string;
  lastUsedAt: string | null;
}

/**
 * `GET /api/mcp-oauth/grants`: newest first, only the connections that can
 * still be used (not ended, and with a token that has not expired).
 */
export interface ConnectedAppsResponse {
  apps: ConnectedAppWire[];
  /**
   * Present, and `true`, only while the server's MCP write flag is on: clients
   * show each app's activity only then.
   */
  writeToolsAvailable?: true;
}

/**
 * `DELETE /api/mcp-oauth/grants/:id`: always this answer, also for an id that
 * is unknown, already ended or someone else's.
 */
export interface DisconnectAppResponse {
  disconnected: true;
}

/*
 * `GET /api/mcp-oauth/grants/:id/activity` answers an ApiKeyActivityResponse
 * (api-keys.ts). For an id that is not the user's, 404 with code
 * `APP_NOT_FOUND`. While the write flag is off, like an unregistered route.
 */
