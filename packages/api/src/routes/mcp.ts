/**
 * /api/mcp — stateless Streamable HTTP MCP endpoint. Auth is an API key
 * (mcp/api-keys.ts) or, while MCP OAuth is live, an OAuth access token
 * (mcp-oauth/access-token.ts), and NOTHING else: session JWTs are
 * shape-rejected, and it is registered WITHOUT the session preHandlers on
 * purpose. One server + transport per POST, JSON responses (no SSE), so any
 * Streamable HTTP MCP client — Claude, Cursor — connects with a URL and an
 * Authorization header. MCP clients behind one NAT, or behind Anthropic's or
 * OpenAI's servers, must not use up each other's rate limit. So it keys on the
 * credential before authentication (mcpRateLimitKey), and on the key or
 * connected app after it (callsByCaller).
 */

import crypto from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { authenticateApiKey } from "../mcp/api-keys.js";
import { hasServerMark } from "../mcp/credential-mark.js";
import { bearerToken, type McpPrincipal } from "../mcp/principal.js";
import { buildMcpServer } from "../mcp/server.js";
import { authenticateAccessToken } from "../mcp-oauth/access-token.js";
import { type McpOAuthSettings, mcpOAuthSettings } from "../mcp-oauth/config.js";
import { mcpAccessOf } from "../mcp-oauth/entitlement.js";
import { bearerChallenge } from "../mcp-oauth/metadata.js";
import { tokenKindOf } from "../mcp-oauth/tokens.js";
import { effectivePlan } from "../org/effective-tier.js";
import { captureDbFailure } from "../report-db-failure.js";
import { clientAddressBucket } from "../security/client-address.js";
import { WindowCounter } from "../security/window-counter.js";

const MINUTE_MS = 60_000;
/** Requests a minute for one credential, or for one address's tokens without a mark. */
const MAX_PER_BUCKET = 60;
/**
 * Requests a minute from one address that carry no token. They cost no lookup,
 * and every app connecting through the same servers starts with one.
 */
const MAX_WITHOUT_TOKEN = 300;
const WITHOUT_TOKEN_PREFIX = "mcp:none:";

/**
 * Whether this endpoint takes such a credential: an API key, or an OAuth access
 * token while live. Only for one with a server mark, which rules out any other
 * prefix.
 */
const isUsableHere = (marked: string): boolean => {
  const oauthKind = tokenKindOf(marked);
  return oauthKind === null || (oauthKind === "access" && mcpOAuthSettings() !== null);
};

/**
 * A credential this server minted has its own bucket (credential-mark.ts tells,
 * without a lookup), so nothing another caller sends from the same address can
 * use it up, not even on a first use after a restart. Every other token shares
 * its address's bucket, so changing a made-up one buys neither a new bucket nor
 * more lookups. Requests without a token have a bucket of their own per
 * address, so those tokens cannot keep a client from finding where to sign in.
 *
 * The address must come from security/client-address.ts, never a forwarding
 * header the client can write (2026-07-21 incident). An IPv6 client counts by
 * its /64, since it can use any address in it.
 */
export function mcpRateLimitKey(request: FastifyRequest): string {
  const token = bearerToken(request.headers.authorization);
  if (!token) return `${WITHOUT_TOKEN_PREFIX}${clientAddressBucket(request)}`;
  if (!hasServerMark(token) || !isUsableHere(token)) {
    return `mcp:invalid:${clientAddressBucket(request)}`;
  }
  // Hash so the raw credential never sits in the limiter's in-memory store.
  return `mcp:${crypto.createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
}

/**
 * Authenticated requests a minute per API key or connected app. The buckets
 * above are per credential, and each refresh gives a connected app another
 * one. Only callers that authenticated are counted, so nobody else can use up
 * an allowance.
 */
export const callsByCaller = new WindowCounter(MAX_PER_BUCKET, MINUTE_MS);

const RATE_LIMIT = {
  max: (_request: FastifyRequest, key: string) =>
    key.startsWith(WITHOUT_TOKEN_PREFIX) ? MAX_WITHOUT_TOKEN : MAX_PER_BUCKET,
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
    if (!callsByCaller.hit(caller.keyId, Date.now())) {
      return reply.code(429).header("retry-after", "60").send({ error: "Too many requests" });
    }
    // Same posture as the assistant chat surface (requireEntitled): when the
    // paywall is on, MCP must not be a free side door to the identical
    // toolset. Checked here because requireEntitled reads the session's
    // userId, which these requests do not carry.
    // A Klorn Teams seat counts (org/effective-tier.ts); no query while
    // TEAMS_ENABLED is closed to the caller.
    const plan = await effectivePlan({ id: caller.userId, plan: user.plan });
    const access = mcpAccessOf({ userId: caller.userId, plan, role: user.role });
    if (access === "none") {
      return reply.code(403).send({
        error: "An active subscription is required to use this feature.",
        code: "ENTITLEMENT_REQUIRED",
      });
    }

    const server = buildMcpServer(caller.userId, plan, {
      keyId: caller.keyId,
      permission: access === "read" ? "read" : caller.permission,
      onlyReads: access === "read",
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
