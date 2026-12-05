/**
 * Connected apps (step A7 PR 5, docs/mcp/oauth-authorization-server.md), under
 * /api/mcp-oauth: what the user connected through MCP OAuth, what each app did,
 * and how to disconnect it. Dark while MCP OAuth is off.
 *
 * A session is all these need. Connecting an app takes an active plan
 * (mcp-oauth.ts), but a user whose plan lapsed must still be able to see and
 * disconnect what they connected.
 */

import type {
  ApiKeyActivityResponse,
  ConnectedAppsResponse,
  DisconnectAppResponse,
} from "@klorn/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { mcpWriteToolsEnabled } from "../config.js";
import { listKeyActivity } from "../mcp/key-activity.js";
import { effectivePermission, grantKeyId } from "../mcp/principal.js";
import { mcpOAuthSettings } from "../mcp-oauth/config.js";
import { disconnectGrant, listUsableGrants, ownsGrant } from "../mcp-oauth/grants.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { liveLimit } from "./mcp-oauth-live.js";

/**
 * What a grant id can look like: a uuid, so letters, digits and hyphens,
 * bounded. Checked before any query, as for API keys (api-keys.ts).
 */
const GRANT_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Not the user's, or no such app: one answer. The code tells it from a dark route's 404. */
const APP_NOT_FOUND = { error: "Connected app not found", code: "APP_NOT_FOUND" } as const;

const RATE_LIMIT = liveLimit(30);
const oauthIsLive = () => mcpOAuthSettings() !== null;

const grantIdOf = (request: FastifyRequest): string | null => {
  const { id } = request.params as { id: string };
  return GRANT_ID.test(id) ? id : null;
};

async function handleList(request: FastifyRequest): Promise<ConnectedAppsResponse> {
  const grants = await listUsableGrants(getUserId(request), new Date());
  const apps = grants.map((grant) => ({
    id: grant.id,
    name: grant.clientLabel,
    permission: effectivePermission(grant.permission),
    connectedAt: grant.createdAt.toISOString(),
    lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
  }));
  return mcpWriteToolsEnabled() ? { apps, writeToolsAvailable: true } : { apps };
}

async function handleDisconnect(request: FastifyRequest): Promise<DisconnectAppResponse> {
  const id = grantIdOf(request);
  if (id) await disconnectGrant(getUserId(request), id, new Date());
  return { disconnected: true };
}

async function handleActivity(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<ApiKeyActivityResponse | FastifyReply> {
  const id = grantIdOf(request);
  const userId = getUserId(request);
  if (!id || !(await ownsGrant(userId, id))) return reply.code(404).send(APP_NOT_FOUND);
  return { activity: await listKeyActivity(userId, grantKeyId(id)) };
}

export async function mcpOAuthGrantRoutes(app: FastifyInstance): Promise<void> {
  const config = { rateLimit: RATE_LIMIT };
  // An onRequest array per route: the rate limiter appends its hook to the one
  // it is given (mcp-oauth-token.ts).
  app.get(
    "/grants",
    { onRequest: [darkRouteGate(oauthIsLive)], preHandler: requireAuth, config },
    handleList,
  );
  app.delete(
    "/grants/:id",
    { onRequest: [darkRouteGate(oauthIsLive)], preHandler: requireAuth, config },
    handleDisconnect,
  );
  // Only writes are audited, so there is nothing to show while write tools are
  // off, as for API keys (api-keys.ts).
  app.get(
    "/grants/:id/activity",
    {
      onRequest: [darkRouteGate(() => oauthIsLive() && mcpWriteToolsEnabled())],
      preHandler: requireAuth,
      config,
    },
    handleActivity,
  );
}
