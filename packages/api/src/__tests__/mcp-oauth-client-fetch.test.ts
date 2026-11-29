/**
 * Step A7 — the real Client ID Metadata Document fetch (fetchClientDocument),
 * with node:https mocked. Pins the parts the injected-fetcher tests cannot see:
 * the SSRF-safe agent, the request headers, the single deadline, and that every
 * failure path settles the promise.
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

const requestMock = vi.hoisted(() => vi.fn());
vi.mock("node:https", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:https")>()),
  request: requestMock,
}));

const { fetchClientDocument } = await import("../mcp-oauth/clients.js");
const { ssrfSafeHttpsAgent } = await import("../notify/ssrf-safe-agent.js");

const URL_UNDER_TEST = "https://claude.ai/oauth/mcp-oauth-client-metadata";

class FakeRequest extends EventEmitter {
  readonly end = vi.fn();
  readonly destroy = vi.fn((error?: Error) => {
    if (error) queueMicrotask(() => this.emit("error", error));
  });
}

type FakeResponse = PassThrough & { statusCode: number; headers: Record<string, string> };

function fakeResponse(status: number, headers: Record<string, string> = {}): FakeResponse {
  return Object.assign(new PassThrough(), { statusCode: status, headers });
}

/** A request that answers with `respond(res)` once the caller has attached its listeners. */
function stubRequest(respond?: (req: FakeRequest) => void): FakeRequest {
  const req = new FakeRequest();
  requestMock.mockImplementationOnce(() => {
    if (respond) queueMicrotask(() => respond(req));
    return req;
  });
  return req;
}

afterEach(() => {
  vi.useRealTimers();
  requestMock.mockReset();
});

describe("fetchClientDocument", () => {
  it("GETs through the SSRF-safe agent with JSON accept and a product user agent", async () => {
    stubRequest((req) => {
      const res = fakeResponse(200, { "cache-control": "public, max-age=300" });
      req.emit("response", res);
      res.end('{"client_id":"x"}');
    });
    await expect(fetchClientDocument(URL_UNDER_TEST)).resolves.toEqual({
      status: 200,
      body: '{"client_id":"x"}',
      cacheControl: "public, max-age=300",
    });
    const [url, options] = requestMock.mock.calls[0];
    expect(url).toBe(URL_UNDER_TEST);
    expect(options.method).toBe("GET");
    expect(options.agent).toBe(ssrfSafeHttpsAgent);
    expect(options.headers).toEqual({
      accept: "application/json",
      "user-agent": "Klorn-MCP-OAuth/1.0 (+https://klorn.ai)",
    });
  });

  it("hands back a non-200 status for the caller to refuse (no redirect is followed)", async () => {
    stubRequest((req) => {
      const res = fakeResponse(302, { location: "https://evil.example/" });
      req.emit("response", res);
      res.end("");
    });
    expect((await fetchClientDocument(URL_UNDER_TEST)).status).toBe(302);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("rejects when the request errors", async () => {
    stubRequest((req) => req.emit("error", new Error("ESSRFBLOCKED")));
    await expect(fetchClientDocument(URL_UNDER_TEST)).rejects.toThrow("ESSRFBLOCKED");
  });

  it("rejects when the response errors mid-body", async () => {
    stubRequest((req) => {
      const res = fakeResponse(200);
      req.emit("response", res);
      res.write('{"client_');
      res.destroy(new Error("ECONNRESET"));
    });
    await expect(fetchClientDocument(URL_UNDER_TEST)).rejects.toThrow("ECONNRESET");
  });

  it("rejects an oversize body", async () => {
    stubRequest((req) => {
      const res = fakeResponse(200);
      req.emit("response", res);
      res.end(Buffer.alloc(16 * 1024 + 1));
    });
    await expect(fetchClientDocument(URL_UNDER_TEST)).rejects.toThrow(/too large/);
  });

  it("times out after five seconds, destroying the request, even if no event follows", async () => {
    vi.useFakeTimers();
    const req = new FakeRequest();
    req.destroy.mockImplementation(() => {});
    requestMock.mockImplementationOnce(() => req);
    const pending = fetchClientDocument(URL_UNDER_TEST);
    const outcome = pending.catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(req.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(req.destroy).toHaveBeenCalledTimes(1);
    expect(await outcome).toBeInstanceOf(Error);
    expect(((await outcome) as Error).message).toMatch(/timed out/);
  });
});
