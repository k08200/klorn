/**
 * Step A7 (docs/mcp/oauth-authorization-server.md) — the issuer and the flag.
 *
 * Clients compare the issuer, PRM `authorization_servers` and the `iss`
 * response parameter as exact strings, so the configured issuer must already
 * be in canonical origin form. Anything else keeps the server dark.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mcpOAuthEnabled } from "../config.js";
import { MCP_RESOURCE_PATH, mcpOAuthSettings, parseIssuer } from "../mcp-oauth/config.js";

const ORIGINAL = {
  flag: process.env.MCP_OAUTH_ENABLED,
  issuer: process.env.MCP_OAUTH_ISSUER,
  nodeEnv: process.env.NODE_ENV,
};

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  restore("MCP_OAUTH_ENABLED", ORIGINAL.flag);
  restore("MCP_OAUTH_ISSUER", ORIGINAL.issuer);
  restore("NODE_ENV", ORIGINAL.nodeEnv);
});

describe("mcpOAuthEnabled", () => {
  it("is off when unset", () => {
    delete process.env.MCP_OAUTH_ENABLED;
    expect(mcpOAuthEnabled()).toBe(false);
  });

  it("accepts the repo's lenient truthy values", () => {
    for (const value of ["true", "1", "yes", "on", " TRUE "]) {
      process.env.MCP_OAUTH_ENABLED = value;
      expect(mcpOAuthEnabled()).toBe(true);
    }
  });

  it("treats anything else as off", () => {
    for (const value of ["", "false", "0", "enabled"]) {
      process.env.MCP_OAUTH_ENABLED = value;
      expect(mcpOAuthEnabled()).toBe(false);
    }
  });
});

describe("parseIssuer", () => {
  const strict = { allowLoopbackHttp: false };
  const dev = { allowLoopbackHttp: true };

  it("accepts an https origin", () => {
    expect(parseIssuer("https://api.klorn.ai", strict)).toBe("https://api.klorn.ai");
  });

  it("trims surrounding whitespace from the env value", () => {
    expect(parseIssuer("  https://api.klorn.ai\n", strict)).toBe("https://api.klorn.ai");
  });

  it("rejects a value that is not exactly an origin", () => {
    for (const raw of [
      "https://api.klorn.ai/",
      "https://api.klorn.ai/oauth",
      "https://api.klorn.ai?x=1",
      "https://api.klorn.ai#x",
      "https://user@api.klorn.ai",
      "https://API.klorn.ai",
      "https://api.klorn.ai:443",
      "https://api.klorn.ai.",
    ]) {
      expect(parseIssuer(raw, strict), raw).toBeNull();
    }
  });

  it("rejects empty, unparsable and non-https values", () => {
    for (const raw of [
      undefined,
      "",
      "api.klorn.ai",
      "ftp://api.klorn.ai",
      "http://api.klorn.ai",
    ]) {
      expect(parseIssuer(raw, strict), String(raw)).toBeNull();
    }
  });

  it("allows plain http only for a loopback host, and only when asked", () => {
    expect(parseIssuer("http://localhost:3001", dev)).toBe("http://localhost:3001");
    expect(parseIssuer("http://127.0.0.1:3001", dev)).toBe("http://127.0.0.1:3001");
    expect(parseIssuer("http://localhost:3001", strict)).toBeNull();
    expect(parseIssuer("http://example.com", dev)).toBeNull();
  });
});

describe("mcpOAuthSettings", () => {
  it("is null while the flag is off, whatever the issuer", () => {
    delete process.env.MCP_OAUTH_ENABLED;
    process.env.MCP_OAUTH_ISSUER = "https://api.klorn.ai";
    expect(mcpOAuthSettings()).toBeNull();
  });

  it("is null when the flag is on but the issuer is missing or malformed", () => {
    process.env.MCP_OAUTH_ENABLED = "true";
    delete process.env.MCP_OAUTH_ISSUER;
    expect(mcpOAuthSettings()).toBeNull();
    process.env.MCP_OAUTH_ISSUER = "https://api.klorn.ai/";
    expect(mcpOAuthSettings()).toBeNull();
  });

  it("refuses a loopback http issuer outside development and test (fails closed)", () => {
    process.env.MCP_OAUTH_ENABLED = "true";
    process.env.MCP_OAUTH_ISSUER = "http://localhost:3001";
    for (const nodeEnv of ["production", "staging", undefined]) {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
      expect(mcpOAuthSettings(), String(nodeEnv)).toBeNull();
    }
    process.env.NODE_ENV = "development";
    expect(mcpOAuthSettings()?.issuer).toBe("http://localhost:3001");
  });

  it("derives every URL from the one issuer string", () => {
    process.env.MCP_OAUTH_ENABLED = "true";
    process.env.MCP_OAUTH_ISSUER = "https://api.klorn.ai";
    expect(MCP_RESOURCE_PATH).toBe("/api/mcp");
    expect(mcpOAuthSettings()).toEqual({
      issuer: "https://api.klorn.ai",
      resource: "https://api.klorn.ai/api/mcp",
      protectedResourceMetadataUrl:
        "https://api.klorn.ai/.well-known/oauth-protected-resource/api/mcp",
      authorizationEndpoint: "https://api.klorn.ai/api/mcp-oauth/authorize",
      tokenEndpoint: "https://api.klorn.ai/api/mcp-oauth/token",
      revocationEndpoint: "https://api.klorn.ai/api/mcp-oauth/revoke",
    });
  });
});
