/**
 * Discovery routes for the MCP OAuth authorisation server (step A7,
 * docs/mcp/oauth-authorization-server.md), registered at the API root:
 *
 *  - GET /.well-known/oauth-authorization-server (RFC 8414; the issuer has no
 *    path, so this is the one URL clients build for it)
 *  - GET /.well-known/oauth-protected-resource/api/mcp (RFC 9728 path-suffixed
 *    form for the resource <issuer>/api/mcp, which clients try first)
 *  - GET /.well-known/oauth-protected-resource (the root form clients fall back
 *    to; ChatGPT documents only this one)
 *
 * All three are dark — Fastify's own 404, byte for byte — unless
 * mcpOAuthSettings() returns settings (flag on and a valid issuer). The gate
 * runs onRequest and re-reads the env per request; the handlers read the
 * settings again for their values and fall back to the same 404.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { mcpWriteToolsEnabled } from "../config.js";
import {
  AUTHORIZATION_SERVER_METADATA_PATH,
  MCP_RESOURCE_PATH,
  type McpOAuthSettings,
  mcpOAuthSettings,
  PROTECTED_RESOURCE_METADATA_PATH,
} from "../mcp-oauth/config.js";
import { authorizationServerMetadata, protectedResourceMetadata } from "../mcp-oauth/metadata.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

type MetadataBuilder = (
  settings: McpOAuthSettings,
  writeToolsEnabled: boolean,
) => Record<string, unknown>;

function metadataHandler(build: MetadataBuilder) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const settings = mcpOAuthSettings();
    if (!settings) return replyRouteNotFound(request, reply);
    return reply.send(build(settings, mcpWriteToolsEnabled()));
  };
}

export async function mcpOAuthMetadataRoutes(app: FastifyInstance): Promise<void> {
  const routeOptions = { onRequest: darkRouteGate(() => mcpOAuthSettings() !== null) };
  const protectedResource = metadataHandler(protectedResourceMetadata);

  app.get(
    AUTHORIZATION_SERVER_METADATA_PATH,
    routeOptions,
    metadataHandler(authorizationServerMetadata),
  );
  app.get(
    `${PROTECTED_RESOURCE_METADATA_PATH}${MCP_RESOURCE_PATH}`,
    routeOptions,
    protectedResource,
  );
  app.get(PROTECTED_RESOURCE_METADATA_PATH, routeOptions, protectedResource);
}
