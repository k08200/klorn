/**
 * Step A7 (docs/mcp/oauth-authorization-server.md) — discovery documents.
 *
 *  - RFC 8414 authorisation server metadata and RFC 9728 protected resource
 *    metadata (path-suffixed and root forms), carrying what Claude and
 *    ChatGPT require before they pick CIMD: the CIMD flag, `none` as the only
 *    token endpoint auth method, S256, and the RFC 9207 `iss` flag.
 *  - Dark while MCP_OAUTH_ENABLED is off or MCP_OAUTH_ISSUER is unusable: the
 *    same 404 as a route that does not exist, byte for byte.
 */

import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpOAuthMetadataRoutes } from "../routes/mcp-oauth-metadata.js";
import { answerRouteNotFound } from "../security/request-log.js";

const ISSUER = "https://api.klorn.ai";
const AS_PATH = "/.well-known/oauth-authorization-server";
const PRM_PATH = "/.well-known/oauth-protected-resource/api/mcp";
const PRM_ROOT_PATH = "/.well-known/oauth-protected-resource";
const PATHS = [AS_PATH, PRM_PATH, PRM_ROOT_PATH];

const ORIGINAL = {
  flag: process.env.MCP_OAUTH_ENABLED,
  issuer: process.env.MCP_OAUTH_ISSUER,
  write: process.env.MCP_WRITE_TOOLS_ENABLED,
};

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** With production's not-found handler (index.ts), so a dark route is compared like for like. */
function bareApp(): FastifyInstance {
  const app = Fastify();
  app.setNotFoundHandler(answerRouteNotFound);
  return app;
}

async function buildApp(): Promise<FastifyInstance> {
  const app = bareApp();
  await app.register(mcpOAuthMetadataRoutes);
  return app;
}

beforeEach(() => {
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.MCP_OAUTH_ISSUER = ISSUER;
  delete process.env.MCP_WRITE_TOOLS_ENABLED;
});

afterEach(() => {
  restore("MCP_OAUTH_ENABLED", ORIGINAL.flag);
  restore("MCP_OAUTH_ISSUER", ORIGINAL.issuer);
  restore("MCP_WRITE_TOOLS_ENABLED", ORIGINAL.write);
});

describe("dark while off", () => {
  async function expectDark(): Promise<void> {
    const app = await buildApp();
    const bare = bareApp();
    for (const path of PATHS) {
      for (const method of ["GET", "HEAD"] as const) {
        for (const url of [path, `${path}?x=1`]) {
          const label = `${method} ${url}`;
          const res = await app.inject({ method, url });
          const unregistered = await bare.inject({ method, url });
          expect(res.statusCode, label).toBe(404);
          // inject() keeps a body on an unregistered HEAD; a real server never
          // sends one, so for HEAD only the status and headers are observable.
          if (method === "GET") expect(res.body, label).toBe(unregistered.body);
          expect(res.headers["content-type"], label).toBe(unregistered.headers["content-type"]);
          expect(res.headers["content-length"], label).toBe(unregistered.headers["content-length"]);
        }
      }
    }
  }

  it("answers an unregistered route's 404 when the flag is off", async () => {
    delete process.env.MCP_OAUTH_ENABLED;
    await expectDark();
  });

  it("answers an unregistered route's 404 when the issuer is missing or malformed", async () => {
    delete process.env.MCP_OAUTH_ISSUER;
    await expectDark();
    process.env.MCP_OAUTH_ISSUER = `${ISSUER}/`;
    await expectDark();
  });
});

describe("GET /.well-known/oauth-authorization-server", () => {
  it("publishes RFC 8414 metadata for a CIMD-only public-client server", async () => {
    const res = await (await buildApp()).inject({ method: "GET", url: AS_PATH });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.json()).toEqual({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/api/mcp-oauth/authorize`,
      token_endpoint: `${ISSUER}/api/mcp-oauth/token`,
      revocation_endpoint: `${ISSUER}/api/mcp-oauth/revoke`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["mcp:read", "offline_access"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("does not advertise registration (no DCR)", async () => {
    const body = (await (await buildApp()).inject({ method: "GET", url: AS_PATH })).json();
    expect(body).not.toHaveProperty("registration_endpoint");
  });

  it("adds mcp:write only while MCP_WRITE_TOOLS_ENABLED is on", async () => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const body = (await (await buildApp()).inject({ method: "GET", url: AS_PATH })).json();
    expect(body.scopes_supported).toEqual(["mcp:read", "mcp:write", "offline_access"]);
  });
});

describe("GET /.well-known/oauth-protected-resource[/api/mcp]", () => {
  it("serves the same RFC 9728 document at the path-suffixed and root URLs", async () => {
    const app = await buildApp();
    const expected = {
      resource: `${ISSUER}/api/mcp`,
      authorization_servers: [ISSUER],
      scopes_supported: ["mcp:read"],
      bearer_methods_supported: ["header"],
      resource_name: "Klorn",
    };
    for (const url of [PRM_PATH, PRM_ROOT_PATH]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(200);
      expect(res.json(), url).toEqual(expected);
    }
  });

  it("never lists offline_access (the spec keeps it out of PRM)", async () => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const body = (await (await buildApp()).inject({ method: "GET", url: PRM_PATH })).json();
    expect(body.scopes_supported).toEqual(["mcp:read", "mcp:write"]);
  });

  it("re-reads the flag per request (no redeploy needed to flip it)", async () => {
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: PRM_PATH })).statusCode).toBe(200);
    process.env.MCP_OAUTH_ENABLED = "false";
    expect((await app.inject({ method: "GET", url: PRM_PATH })).statusCode).toBe(404);
  });
});
