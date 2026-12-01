/** What every /api/mcp-oauth route shares while the server may be dark. */

import type { FastifyReply, FastifyRequest } from "fastify";
import { type McpOAuthSettings, mcpOAuthSettings } from "../mcp-oauth/config.js";
import { GLOBAL_MAX_PER_WINDOW, GLOBAL_WINDOW } from "../security/rate-limit-identity.js";
import { replyRouteNotFound } from "./dark-route-gate.js";

/**
 * A per-route limit that applies only while the server is live. While dark the
 * route keeps the global limit, like every other dark route: a tighter limit
 * would answer 429 where an unknown route answers 404, which tells a prober the
 * route exists.
 */
export function liveLimit(max: number) {
  return {
    max: () => (mcpOAuthSettings() ? max : GLOBAL_MAX_PER_WINDOW),
    timeWindow: GLOBAL_WINDOW,
  };
}

type Handler = (
  request: FastifyRequest,
  reply: FastifyReply,
  settings: McpOAuthSettings,
) => Promise<FastifyReply>;

/** Re-reads the settings for the handler; the onRequest gate already ran. */
export function withSettings(handler: Handler) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const settings = mcpOAuthSettings();
    if (!settings) return replyRouteNotFound(request, reply);
    return handler(request, reply, settings);
  };
}
