/**
 * The back-channel half of the MCP OAuth server (step A7 PR 3,
 * docs/mcp/oauth-authorization-server.md), called by Claude's and ChatGPT's
 * servers, never by a browser page of ours:
 *
 *  - POST /token — an authorisation code or a refresh token for new tokens.
 *  - POST /revoke — RFC 7009.
 *
 * No session: the request proves itself with what it presents. Clients are
 * public, so any client credential is refused. Form bodies only (RFC 6749
 * §3.2). The form parser is registered in this plugin's own scope, so the
 * consent decision in mcp-oauth.ts stays JSON-only, which a cross-site HTML
 * form cannot send. Both routes are dark until mcpOAuthSettings() returns
 * settings.
 */

import formbody from "@fastify/formbody";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isAllowedOAuthClient } from "../mcp-oauth/clients.js";
import { type McpOAuthSettings, mcpOAuthSettings } from "../mcp-oauth/config.js";
import {
  exchangeAuthorizationCode,
  refreshGrant,
  revokeByToken,
} from "../mcp-oauth/token-exchange.js";
import {
  hasClientCredentials,
  readForm,
  readParam,
  readTokenRequest,
  type TokenErrorCode,
} from "../mcp-oauth/token-params.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { liveLimit, withSettings } from "./mcp-oauth-live.js";

/**
 * Per address, and an app's users share its servers' addresses. Each connected
 * user refreshes about once an hour, so this covers thousands of them.
 */
const TOKEN_RATE_LIMIT = liveLimit(60);
const REVOKE_RATE_LIMIT = liveLimit(30);
const MAX_BODY_BYTES = 16 * 1024;
const FORM_TYPE = "application/x-www-form-urlencoded";

function isForm(request: FastifyRequest): boolean {
  const type = request.headers["content-type"] ?? "";
  return type.split(";")[0]?.trim().toLowerCase() === FORM_TYPE;
}

function usesHttpBasic(request: FastifyRequest): boolean {
  return /^basic\s/i.test(request.headers.authorization ?? "");
}

/**
 * RFC 6749 §5.1: no token may be cached. index.ts sets no-store on every
 * response; it is restated here so this endpoint does not depend on that.
 */
function neverCache(reply: FastifyReply): FastifyReply {
  return reply.header("cache-control", "no-store").header("pragma", "no-cache");
}

function sendError(reply: FastifyReply, error: TokenErrorCode, description?: string): FastifyReply {
  return reply
    .code(error === "invalid_client" ? 401 : 400)
    .send(description ? { error, error_description: description } : { error });
}

/** RFC 6749 §5.2: a refused Authorization header is answered with its scheme. */
function refuseHttpBasic(reply: FastifyReply): FastifyReply {
  return sendError(reply.header("www-authenticate", 'Basic realm="Klorn"'), "invalid_client");
}

async function handleToken(
  request: FastifyRequest,
  reply: FastifyReply,
  settings: McpOAuthSettings,
): Promise<FastifyReply> {
  neverCache(reply);
  if (!isForm(request)) return sendError(reply, "invalid_request");
  if (usesHttpBasic(request)) return refuseHttpBasic(reply);
  const read = readTokenRequest(request.body);
  if (!read.ok) return sendError(reply, read.error);
  // Checked again here, so taking a client off the list also stops its refreshes.
  if (!isAllowedOAuthClient(read.request.clientId)) return sendError(reply, "invalid_client");

  const outcome =
    read.request.grantType === "authorization_code"
      ? await exchangeAuthorizationCode(read.request, settings.resource)
      : await refreshGrant(read.request, settings.resource);
  return outcome.ok
    ? reply.send(outcome.response)
    : sendError(reply, outcome.error, outcome.description);
}

async function handleRevoke(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  neverCache(reply);
  const form = isForm(request) ? readForm(request.body) : null;
  if (!form) return sendError(reply, "invalid_request");
  if (usesHttpBasic(request)) return refuseHttpBasic(reply);
  if (hasClientCredentials(form)) return sendError(reply, "invalid_client");
  const token = readParam(form, "token");
  if (!token) return sendError(reply, "invalid_request");
  await revokeByToken(token);
  return reply.code(200).send();
}

export async function mcpOAuthTokenRoutes(app: FastifyInstance): Promise<void> {
  await app.register(formbody, { bodyLimit: MAX_BODY_BYTES });
  const dark = darkRouteGate(() => mcpOAuthSettings() !== null);

  // An array per route: the rate limiter appends its hook to the one it is
  // given, so a shared array would put the first route's limit on the second.
  app.post(
    "/token",
    { onRequest: [dark], config: { rateLimit: TOKEN_RATE_LIMIT } },
    withSettings(handleToken),
  );
  app.post(
    "/revoke",
    { onRequest: [dark], config: { rateLimit: REVOKE_RATE_LIMIT } },
    withSettings((request, reply) => handleRevoke(request, reply)),
  );
}
