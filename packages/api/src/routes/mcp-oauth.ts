/**
 * The authorisation step of the MCP OAuth server (step A7 PR 2,
 * docs/mcp/oauth-authorization-server.md), under /api/mcp-oauth:
 *
 *  - GET /authorize — public (the browser arrives from Claude or ChatGPT).
 *    Proves client_id against the allowlist and redirect_uri against the
 *    client's metadata document before any redirect; then validates the rest,
 *    parks the request, sets the browser binding cookie, and sends the browser
 *    to the web app's consent page.
 *  - GET /requests/:handle — session. What the consent screen shows; claims the
 *    request for this user on first view.
 *  - POST /requests/:handle/decision — session. Approve or deny, once; answers
 *    with the URL the page navigates to (the client's registered redirect URI
 *    with a code or access_denied, plus state and iss).
 *
 * Every route is dark (an unregistered route's 404) until mcpOAuthSettings()
 * returns settings. The two session routes also need entitlement: with the
 * paywall on, MCP is a paid surface on every path (routes/mcp.ts).
 */

import type { ApiKeyPermissionWire } from "@klorn/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireEntitled } from "../billing/entitlement-guard.js";
import { mcpWriteToolsEnabled } from "../config.js";
import { prisma } from "../db.js";
import { issueAuthorizationCode } from "../mcp-oauth/authorization-codes.js";
import {
  authorizationResponseUrl,
  readClientParams,
  validateAuthorizationParams,
} from "../mcp-oauth/authorize-params.js";
import {
  clearBindingCookie,
  readBindingCookie,
  setBindingCookie,
} from "../mcp-oauth/binding-cookie.js";
import { type ResolveOAuthClientError, resolveOAuthClient } from "../mcp-oauth/clients.js";
import { type McpOAuthSettings, mcpOAuthSettings } from "../mcp-oauth/config.js";
import {
  type AuthorizationRequest,
  parkAuthorization,
  takeAuthorization,
  viewAuthorization,
} from "../mcp-oauth/pending-authorizations.js";
import { clientAddressBucket } from "../security/client-address.js";
import { GLOBAL_MAX_PER_WINDOW, GLOBAL_WINDOW } from "../security/rate-limit-identity.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

/**
 * The consent wording the web page shows, recorded with every approval (Google
 * Limited Use: the user agreed to this transfer in these words). Bump it
 * whenever the page's disclosure text changes.
 */
export const CONSENT_VERSION = "2026-11-29";

const HANDLE = /^[0-9a-f]{64}$/;

/**
 * A per-route limit that applies only while the server is live. While dark the
 * route keeps the global limit, like every other dark route: a tighter limit
 * would answer 429 where an unknown route answers 404, which tells a prober the
 * route exists.
 */
function liveLimit(max: number) {
  return {
    max: () => (mcpOAuthSettings() ? max : GLOBAL_MAX_PER_WINDOW),
    timeWindow: GLOBAL_WINDOW,
  };
}
/** Unauthenticated and parks state: tight. A person connecting needs one or two. */
const AUTHORIZE_RATE_LIMIT = liveLimit(10);
const CONSENT_RATE_LIMIT = liveLimit(30);

const NOT_FOUND = {
  error: "This connection request was not found or has expired.",
  code: "REQUEST_NOT_FOUND",
};
const WRONG_BROWSER = {
  error: "Open this from the app where you started connecting, in the same browser.",
  code: "WRONG_BROWSER",
};

/** RFC 6749 errors answered directly, because the redirect target is not proven. */
const CLIENT_FAILURES: Record<ResolveOAuthClientError, { status: number; error: string }> = {
  unknown_client: { status: 400, error: "invalid_client" },
  invalid_client_metadata: { status: 400, error: "invalid_client" },
  client_metadata_unavailable: { status: 503, error: "temporarily_unavailable" },
};

type Handler = (
  request: FastifyRequest,
  reply: FastifyReply,
  settings: McpOAuthSettings,
) => Promise<FastifyReply>;

/** Re-reads the settings for the handler; the onRequest gate already ran. */
function withSettings(handler: Handler) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const settings = mcpOAuthSettings();
    if (!settings) return replyRouteNotFound(request, reply);
    return handler(request, reply, settings);
  };
}

async function handleAuthorize(
  request: FastifyRequest,
  reply: FastifyReply,
  settings: McpOAuthSettings,
): Promise<FastifyReply> {
  const query = request.query as Record<string, unknown>;
  const params = readClientParams(query);
  if (!params) {
    return reply.code(400).send({
      error: "invalid_request",
      error_description: "client_id and redirect_uri are required.",
    });
  }
  const resolved = await resolveOAuthClient(params.clientId);
  if (!resolved.ok) {
    const failure = CLIENT_FAILURES[resolved.error];
    return reply.code(failure.status).send({ error: failure.error });
  }
  if (!resolved.client.redirectUris.includes(params.redirectUri)) {
    return reply.code(400).send({
      error: "invalid_request",
      error_description: "redirect_uri is not registered for this client.",
    });
  }

  const back = (values: Record<string, string | null>) =>
    reply.redirect(authorizationResponseUrl(params.redirectUri, settings.issuer, values), 302);
  const result = validateAuthorizationParams(query, {
    client: resolved.client,
    redirectUri: params.redirectUri,
    settings,
    writeToolsEnabled: mcpWriteToolsEnabled(),
  });
  if (!result.ok) return back({ error: result.error, state: result.state });

  const parked = parkAuthorization(result.request, clientAddressBucket(request));
  if (!parked) return back({ error: "temporarily_unavailable", state: result.request.state });
  const consent = new URL(settings.consentPageUrl);
  // In the fragment: never sent to the web host, never in a Referer; the page
  // strips it from history once read.
  consent.hash = new URLSearchParams({ request: parked.handle }).toString();
  reply.header("set-cookie", setBindingCookie(parked.binding));
  return reply.redirect(consent.href, 302);
}

function replyLookupFailure(reply: FastifyReply, error: "not_found" | "wrong_browser") {
  return error === "wrong_browser"
    ? reply.code(403).send(WRONG_BROWSER)
    : reply.code(404).send(NOT_FOUND);
}

/** What the user may still be granted: read_write only while write tools exist. */
function grantablePermission(pending: AuthorizationRequest): ApiKeyPermissionWire {
  return pending.permissionRequested === "read_write" && mcpWriteToolsEnabled()
    ? "read_write"
    : "read";
}

async function handleView(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const { handle } = request.params as { handle: string };
  if (!HANDLE.test(handle)) return reply.code(404).send(NOT_FOUND);
  const userId = getUserId(request);
  // The account first, so a failed lookup never leaves the request claimed.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) return reply.code(404).send(NOT_FOUND);
  const found = viewAuthorization(handle, userId, readBindingCookie(request.headers.cookie));
  if (!found.ok) return replyLookupFailure(reply, found.error);
  return reply.send({
    client: {
      label: found.request.clientLabel,
      operator: found.request.clientOperator,
      redirectHost: found.request.redirectHost,
    },
    permissionRequested: grantablePermission(found.request),
    account: { email: user.email },
    consentVersion: CONSENT_VERSION,
  });
}

/** `{approve: boolean, permission?: "read" | "read_write"}`, or null. */
function readDecision(
  body: unknown,
): { approve: boolean; permission: ApiKeyPermissionWire } | null {
  if (typeof body !== "object" || body === null) return null;
  const { approve, permission } = body as Record<string, unknown>;
  if (typeof approve !== "boolean") return null;
  if (permission !== undefined && permission !== "read" && permission !== "read_write") return null;
  return { approve, permission: permission ?? "read" };
}

async function handleDecision(
  request: FastifyRequest,
  reply: FastifyReply,
  settings: McpOAuthSettings,
): Promise<FastifyReply> {
  const { handle } = request.params as { handle: string };
  if (!HANDLE.test(handle)) return reply.code(404).send(NOT_FOUND);
  const decision = readDecision(request.body);
  if (!decision)
    return reply.code(400).send({ error: "Invalid decision.", code: "INVALID_DECISION" });

  const userId = getUserId(request);
  const taken = takeAuthorization(handle, userId, readBindingCookie(request.headers.cookie));
  if (!taken.ok) return replyLookupFailure(reply, taken.error);
  reply.header("set-cookie", clearBindingCookie());
  const pending = taken.request;
  const answer = (values: Record<string, string | null>) =>
    reply.send({
      redirectTo: authorizationResponseUrl(pending.redirectUri, settings.issuer, values),
    });

  if (!decision.approve) return answer({ error: "access_denied", state: pending.state });
  const permission =
    decision.permission === "read_write" ? grantablePermission(pending) : ("read" as const);
  const code = issueAuthorizationCode({
    userId,
    clientId: pending.clientId,
    clientLabel: pending.clientLabel,
    redirectUri: pending.redirectUri,
    codeChallenge: pending.codeChallenge,
    resource: pending.resource,
    permission,
    offlineAccess: pending.offlineAccess,
    consentedAt: new Date().toISOString(),
    consentVersion: CONSENT_VERSION,
  });
  if (!code) return answer({ error: "temporarily_unavailable", state: pending.state });
  return answer({ code, state: pending.state });
}

export async function mcpOAuthRoutes(app: FastifyInstance): Promise<void> {
  const dark = darkRouteGate(() => mcpOAuthSettings() !== null);
  const session = [requireAuth, requireEntitled];
  const consentConfig = { rateLimit: CONSENT_RATE_LIMIT };

  app.get(
    "/authorize",
    { onRequest: [dark], config: { rateLimit: AUTHORIZE_RATE_LIMIT } },
    withSettings(handleAuthorize),
  );
  app.get(
    "/requests/:handle",
    { onRequest: [dark], preHandler: session, config: consentConfig },
    withSettings((request, reply) => handleView(request, reply)),
  );
  app.post(
    "/requests/:handle/decision",
    { onRequest: [dark], preHandler: session, config: consentConfig },
    withSettings(handleDecision),
  );
}
