/**
 * Step A7 (docs/mcp/oauth-authorization-server.md) — client identification.
 *
 * Only allowlisted Client ID Metadata Document URLs are ever fetched. The
 * document is validated against the spec's MUSTs plus our own pins: the
 * redirect host is fixed per client, and the client must be able to use the
 * public-client (`none`) token endpoint method, the only one we offer.
 */

import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_OAUTH_CLIENTS,
  type ClientDocumentResponse,
  clearOAuthClientCache,
  MAX_DOCUMENT_BYTES,
  readCappedBody,
  resolveOAuthClient,
} from "../mcp-oauth/clients.js";

const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CHATGPT = "https://chatgpt.com/oauth/client.json";

function claudeDocument(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    client_id: CLAUDE,
    client_name: "Claude",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    ...overrides,
  });
}

function ok(body: string, cacheControl?: string): ClientDocumentResponse {
  return { status: 200, body, cacheControl };
}

beforeEach(() => {
  clearOAuthClientCache();
});

describe("ALLOWED_OAUTH_CLIENTS", () => {
  it("names exactly Claude and ChatGPT, each pinned to its own redirect host", () => {
    expect(
      ALLOWED_OAUTH_CLIENTS.map((c) => [c.clientId, c.redirectHost, c.label, c.operator]),
    ).toEqual([
      [CLAUDE, "claude.ai", "Claude", "Anthropic"],
      [CHATGPT, "chatgpt.com", "ChatGPT", "OpenAI"],
    ]);
  });
});

describe("resolveOAuthClient", () => {
  it("refuses a client_id outside the allowlist without fetching anything", async () => {
    const fetchDocument = vi.fn();
    for (const id of [
      "https://evil.example/oauth/client.json",
      `${CLAUDE}/`,
      CLAUDE.toUpperCase(),
      "https://claude.ai/oauth/claude-code-client-metadata",
      "",
    ]) {
      expect(await resolveOAuthClient(id, { fetchDocument })).toEqual({
        ok: false,
        error: "unknown_client",
      });
    }
    expect(fetchDocument).not.toHaveBeenCalled();
  });

  it("resolves Claude's document to our label and its redirect URIs", async () => {
    const fetchDocument = vi.fn(async () => ok(claudeDocument()));
    expect(await resolveOAuthClient(CLAUDE, { fetchDocument })).toEqual({
      ok: true,
      client: {
        clientId: CLAUDE,
        label: "Claude",
        operator: "Anthropic",
        redirectHost: "claude.ai",
        redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
      },
    });
    expect(fetchDocument).toHaveBeenCalledWith(CLAUDE);
  });

  it("accepts ChatGPT's document, which prefers private_key_jwt but also supports none", async () => {
    const body = JSON.stringify({
      client_id: CHATGPT,
      client_name: "ChatGPT",
      redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    });
    const result = await resolveOAuthClient(CHATGPT, { fetchDocument: async () => ok(body) });
    expect(result.ok && result.client.redirectUris).toEqual([
      "https://chatgpt.com/connector_platform_oauth_redirect",
    ]);
  });

  it("refuses a document whose only auth method is not none", async () => {
    const body = claudeDocument({ token_endpoint_auth_method: "private_key_jwt" });
    expect(await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) })).toEqual({
      ok: false,
      error: "invalid_client_metadata",
    });
  });

  it("treats an absent auth method as client_secret_basic and refuses it", async () => {
    const body = claudeDocument({ token_endpoint_auth_method: undefined });
    const result = await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) });
    expect(result).toEqual({ ok: false, error: "invalid_client_metadata" });
  });

  it("refuses a document whose client_id does not equal the URL exactly", async () => {
    const body = claudeDocument({ client_id: `${CLAUDE}?x=1` });
    expect(await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) })).toEqual({
      ok: false,
      error: "invalid_client_metadata",
    });
  });

  it("refuses a document without a client_name or redirect_uris", async () => {
    for (const overrides of [
      { client_name: undefined },
      { client_name: "" },
      { redirect_uris: undefined },
      { redirect_uris: [] },
      { redirect_uris: "https://claude.ai/api/mcp/auth_callback" },
    ]) {
      clearOAuthClientCache();
      const body = claudeDocument(overrides);
      const result = await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) });
      expect(result, JSON.stringify(overrides)).toEqual({
        ok: false,
        error: "invalid_client_metadata",
      });
    }
  });

  it("drops redirect URIs that are not https on the pinned host", async () => {
    const body = claudeDocument({
      redirect_uris: [
        "https://claude.ai/api/mcp/auth_callback",
        "https://evil.example/cb",
        "http://claude.ai/api/mcp/auth_callback",
        "https://claude.ai.evil.example/cb",
        "https://user@claude.ai/cb",
        "https://claude.ai:8443/cb",
        42,
        "not a url",
      ],
    });
    const result = await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) });
    expect(result.ok && result.client.redirectUris).toEqual([
      "https://claude.ai/api/mcp/auth_callback",
    ]);
  });

  it("drops every redirect URI the URL parser would rewrite, even onto the pinned host", async () => {
    const rewritten = [
      "https:claude.ai/api/mcp/auth_callback",
      "https://claude.ai\\api/mcp/auth_callback",
      "https://claude.ai\\@evil.example/",
      "https://claude。ai/api/mcp/auth_callback",
      "https://CLAUDE.ai/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback\n",
      "https://claude.ai/api/mcp/\tauth_callback",
      " https://claude.ai/api/mcp/auth_callback",
      "https://claude.ai:443/api/mcp/auth_callback",
      "https://claude.ai",
      "https://claude.ai./api/mcp/auth_callback",
    ];
    const body = claudeDocument({
      redirect_uris: [...rewritten, "https://claude.ai/api/mcp/auth_callback"],
    });
    const result = await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) });
    expect(result.ok && result.client.redirectUris).toEqual([
      "https://claude.ai/api/mcp/auth_callback",
    ]);
  });

  it("refuses a document left with no usable redirect URI", async () => {
    const body = claudeDocument({ redirect_uris: ["https://evil.example/cb"] });
    expect(await resolveOAuthClient(CLAUDE, { fetchDocument: async () => ok(body) })).toEqual({
      ok: false,
      error: "invalid_client_metadata",
    });
  });

  it("refuses non-JSON, non-object and non-200 responses", async () => {
    for (const response of [
      ok("<html>"),
      ok("[]"),
      ok("null"),
      { status: 302, body: claudeDocument() },
      { status: 500, body: claudeDocument() },
    ]) {
      clearOAuthClientCache();
      const result = await resolveOAuthClient(CLAUDE, { fetchDocument: async () => response });
      expect(result, JSON.stringify(response.status)).toEqual({
        ok: false,
        error: "invalid_client_metadata",
      });
    }
  });

  it("reports a failed fetch as unavailable", async () => {
    const fetchDocument = async (): Promise<ClientDocumentResponse> => {
      throw new Error("ETIMEDOUT");
    };
    expect(await resolveOAuthClient(CLAUDE, { fetchDocument })).toEqual({
      ok: false,
      error: "client_metadata_unavailable",
    });
  });
});

describe("resolveOAuthClient — caching", () => {
  it("caches a good document for its max-age", async () => {
    let now = 1_000_000;
    const fetchDocument = vi.fn(async () => ok(claudeDocument(), "public, max-age=300"));
    const deps = { fetchDocument, now: () => now };
    await resolveOAuthClient(CLAUDE, deps);
    now += 299_000;
    await resolveOAuthClient(CLAUDE, deps);
    expect(fetchDocument).toHaveBeenCalledTimes(1);
    now += 2_000;
    await resolveOAuthClient(CLAUDE, deps);
    expect(fetchDocument).toHaveBeenCalledTimes(2);
  });

  it("caps max-age at five minutes and defaults to five minutes", async () => {
    let now = 0;
    const capped = vi.fn(async () => ok(claudeDocument(), "max-age=86400"));
    await resolveOAuthClient(CLAUDE, { fetchDocument: capped, now: () => now });
    now = 299_000;
    await resolveOAuthClient(CLAUDE, { fetchDocument: capped, now: () => now });
    expect(capped).toHaveBeenCalledTimes(1);
    now = 301_000;
    await resolveOAuthClient(CLAUDE, { fetchDocument: capped, now: () => now });
    expect(capped).toHaveBeenCalledTimes(2);

    clearOAuthClientCache();
    now = 0;
    const plain = vi.fn(async () => ok(claudeDocument()));
    await resolveOAuthClient(CLAUDE, { fetchDocument: plain, now: () => now });
    now = 299_000;
    await resolveOAuthClient(CLAUDE, { fetchDocument: plain, now: () => now });
    expect(plain).toHaveBeenCalledTimes(1);
    now = 301_000;
    await resolveOAuthClient(CLAUDE, { fetchDocument: plain, now: () => now });
    expect(plain).toHaveBeenCalledTimes(2);
  });

  it("does not cache when told no-store or max-age=0", async () => {
    for (const cacheControl of ["no-store", "max-age=0", "private, no-store, max-age=300"]) {
      clearOAuthClientCache();
      const fetchDocument = vi.fn(async () => ok(claudeDocument(), cacheControl));
      await resolveOAuthClient(CLAUDE, { fetchDocument });
      await resolveOAuthClient(CLAUDE, { fetchDocument });
      expect(fetchDocument, cacheControl).toHaveBeenCalledTimes(2);
    }
  });

  it("remembers a refused document for 30 seconds, then fetches again", async () => {
    let now = 0;
    const fetchDocument = vi
      .fn<() => Promise<ClientDocumentResponse>>()
      .mockResolvedValueOnce({ status: 503, body: "" })
      .mockResolvedValueOnce(ok(claudeDocument()));
    const deps = { fetchDocument, now: () => now };
    expect((await resolveOAuthClient(CLAUDE, deps)).ok).toBe(false);
    now = 29_999;
    expect(await resolveOAuthClient(CLAUDE, deps)).toEqual({
      ok: false,
      error: "invalid_client_metadata",
    });
    expect(fetchDocument).toHaveBeenCalledTimes(1);
    now = 30_000;
    expect((await resolveOAuthClient(CLAUDE, deps)).ok).toBe(true);
    expect(fetchDocument).toHaveBeenCalledTimes(2);
  });

  it("remembers a failed fetch for 30 seconds too", async () => {
    let now = 0;
    const fetchDocument = vi.fn(async (): Promise<ClientDocumentResponse> => {
      throw new Error("ECONNRESET");
    });
    const deps = { fetchDocument, now: () => now };
    await resolveOAuthClient(CLAUDE, deps);
    now = 10_000;
    expect(await resolveOAuthClient(CLAUDE, deps)).toEqual({
      ok: false,
      error: "client_metadata_unavailable",
    });
    expect(fetchDocument).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight fetch between concurrent lookups", async () => {
    let release: (value: ClientDocumentResponse) => void = () => {};
    const fetchDocument = vi.fn(
      () =>
        new Promise<ClientDocumentResponse>((resolve) => {
          release = resolve;
        }),
    );
    const a = resolveOAuthClient(CLAUDE, { fetchDocument });
    const b = resolveOAuthClient(CLAUDE, { fetchDocument });
    release(ok(claudeDocument()));
    expect((await a).ok && (await b).ok).toBe(true);
    expect(fetchDocument).toHaveBeenCalledTimes(1);
  });
});

describe("readCappedBody", () => {
  it("returns a body at the cap", async () => {
    const body = "a".repeat(MAX_DOCUMENT_BYTES);
    expect(await readCappedBody(Readable.from([body]), MAX_DOCUMENT_BYTES)).toBe(body);
  });

  it("rejects one byte over the cap and destroys the stream", async () => {
    const stream = Readable.from([Buffer.alloc(MAX_DOCUMENT_BYTES), Buffer.from("x")]);
    await expect(readCappedBody(stream, MAX_DOCUMENT_BYTES)).rejects.toThrow(/too large/);
    expect(stream.destroyed).toBe(true);
  });

  it("decodes multi-chunk UTF-8 without splitting characters", async () => {
    const bytes = Buffer.from("클로른", "utf8");
    const stream = Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]);
    expect(await readCappedBody(stream, MAX_DOCUMENT_BYTES)).toBe("클로른");
  });
});

describe("readCappedBody — a stream that closes without ending", () => {
  it("rejects instead of staying pending", async () => {
    const stream = new Readable({ read() {} });
    const body = readCappedBody(stream, MAX_DOCUMENT_BYTES);
    stream.push("partial");
    stream.destroy();
    await expect(body).rejects.toThrow(/closed before it ended/);
  });
});
