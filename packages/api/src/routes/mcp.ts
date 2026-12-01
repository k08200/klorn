/**
 * /api/mcp — stateless Streamable HTTP MCP endpoint. Auth is an API key
 * (mcp/api-keys.ts) or, while MCP OAuth is live, an OAuth access token
 * (mcp-oauth/access-token.ts), and NOTHING else: session JWTs are
 * shape-rejected, and it is registered WITHOUT the session preHandlers on
 * purpose. One server + transport per POST, JSON responses (no SSE), so any
 * Streamable HTTP MCP client — Claude, Cursor — connects with a URL and an
 * Authorization header. Rate limit keys on the (hashed) credential, not the
 * caller IP: MCP clients behind one NAT, or behind Anthropic's or OpenAI's
 * servers, must not share a bucket.
 */

import crypto from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isEntitled } from "../billing/stripe.js";
import { PAYWALL_ENABLED } from "../config.js";
import { prisma } from "../db.js";
import { authenticateApiKey } from "../mcp/api-keys.js";
import { bearerToken, type McpPrincipal } from "../mcp/principal.js";
import { buildMcpServer } from "../mcp/server.js";
import { authenticateAccessToken } from "../mcp-oauth/access-token.js";
import { type McpOAuthSettings, mcpOAuthSettings } from "../mcp-oauth/config.js";
import { bearerChallenge } from "../mcp-oauth/metadata.js";
import { tokenKindOf } from "../mcp-oauth/tokens.js";
import { effectivePlan } from "../org/effective-tier.js";
import { captureDbFailure } from "../report-db-failure.js";
import { clientAddress } from "../security/client-address.js";

const API_KEY_SHAPE = /^klorn_sk_[0-9a-f]{64}$/;

/** Shaped like a credential this endpoint accepts (OAuth access tokens only while live). */
const hasCredentialShape = (token: string): boolean =>
  API_KEY_SHAPE.test(token) || (tokenKindOf(token) === "access" && mcpOAuthSettings() !== null);

/**
 * Per-credential buckets ONLY for syntactically valid ones — anything else
 * (garbage bearers, no header) collapses into one bucket per UNSPOOFABLE
 * ip. Two prior findings live here: hashing an arbitrary header would hand a
 * fresh bucket to every rotated garbage value, and the address must come from
 * security/client-address.ts, never a forwarding header the client can write
 * (2026-07-21 incident).
 */
export function mcpRateLimitKey(request: FastifyRequest): string {
  const token = bearerToken(request.headers.authorization);
  if (token && hasCredentialShape(token)) {
    // Hash so the raw credential never sits in the limiter's in-memory store.
    return `mcp:${crypto.createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
  }
  return `mcp:invalid:${clientAddress(request)}`;
}

const RATE_LIMIT = {
  max: 60,
  timeWindow: "1 minute",
  keyGenerator: mcpRateLimitKey,
};

/** Each credential is told apart by its shape, so a request makes at most one lookup. */
async function authenticate(
  authorization: string | undefined,
  oauth: McpOAuthSettings | null,
): Promise<McpPrincipal | null> {
  const key = await authenticateApiKey(authorization);
  if (key || !oauth) return key;
  const token = bearerToken(authorization);
  return token ? authenticateAccessToken(token, oauth) : null;
}

/** A 401; while MCP OAuth is live it also says where to sign in. The body is the same either way. */
function unauthorized(
  request: FastifyRequest,
  reply: FastifyReply,
  oauth: McpOAuthSettings | null,
  error: string,
): FastifyReply {
  if (oauth) {
    const tokenPresented = bearerToken(request.headers.authorization) !== null;
    reply.header("www-authenticate", bearerChallenge(oauth, tokenPresented));
  }
  return reply.code(401).send({ error });
}

export async function mcpRoutes(app: FastifyInstance) {
  app.post("/", { config: { rateLimit: RATE_LIMIT } }, async (request, reply) => {
    const oauth = mcpOAuthSettings();
    const caller = await authenticate(request.headers.authorization, oauth);
    if (!caller) {
      const error = "A valid Klorn API key is required (Authorization: Bearer klorn_sk_…).";
      return unauthorized(request, reply, oauth, error);
    }
    const user = await prisma.user.findUnique({
      where: { id: caller.userId },
      select: { plan: true, role: true },
    });
    if (!user) return unauthorized(request, reply, oauth, "Key owner not found.");
    // Same posture as the assistant chat surface (requireEntitled): when the
    // paywall is on, MCP must not be a free side door to the identical
    // toolset. Checked here because requireEntitled reads the session's
    // userId, which these requests do not carry.
    // A Klorn Teams seat counts (org/effective-tier.ts); no query while
    // TEAMS_ENABLED is closed to the caller.
    const plan = await effectivePlan({ id: caller.userId, plan: user.plan });
    if (PAYWALL_ENABLED && !isEntitled(plan, user.role ?? undefined)) {
      return reply.code(403).send({
        error: "An active subscription is required to use this feature.",
        code: "ENTITLEMENT_REQUIRED",
      });
    }

    const server = buildMcpServer(caller.userId, plan, {
      keyId: caller.keyId,
      permission: caller.permission,
    });
    const transport = new StreamableHTTPServerTransport({
      // Stateless: no session ids, every POST self-contained.
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    // The SDK writes to the raw response; hijack so Fastify doesn't also.
    // Hijacking skips the app's onSend hook, so its Cache-Control must be
    // restated by hand — MCP responses carry Gmail-derived PII and must
    // never be cached (index.ts onSend rationale, CASA/ASVS V8).
    reply.hijack();
    reply.raw.setHeader("cache-control", "no-store");
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (err) {
      captureDbFailure("[MCP] transport failed", err, {
        tags: { scope: "mcp.transport" },
        extra: { userId: caller.userId },
      });
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "content-type": "application/json" });
        reply.raw.end(JSON.stringify({ error: "MCP transport failure." }));
      } else {
        reply.raw.end();
      }
    }
  });

  // Stateless mode has no SSE stream to GET and no session to DELETE.
  const postOnly = async (_request: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).send({ error: "Stateless MCP endpoint: POST only." });
  app.get("/", postOnly);
  app.delete("/", postOnly);
}
