/** The per-request limits, through the real SDK client with only fetch replaced. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAnthropicClient,
  createAnthropicCompletion,
  readAnthropicCallOptions,
} from "../providers/anthropic-native.js";

const fetchMock = vi.fn();
const send = (request?: { maxRetries?: number; signal?: AbortSignal }) =>
  createAnthropicCompletion(
    createAnthropicClient("sk-ant-test", 5_000),
    { model: "claude-haiku-5-5", messages: [{ role: "user", content: "hi" }], max_tokens: 10 },
    "claude-haiku-5-5",
    readAnthropicCallOptions({}),
    request,
  );

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("Anthropic request limits", () => {
  it("makes one HTTP request with maxRetries 0, where the SDK would try again", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response('{"type":"error","error":{"type":"api_error","message":"x"}}', {
          status: 500,
          headers: { "content-type": "application/json", "retry-after-ms": "1" },
        }),
    );
    await expect(send({ maxRetries: 0 })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(send()).rejects.toThrow();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(2);
  });

  it("cancels a running request when the signal fires", async () => {
    const stop = new AbortController();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const running = send({ maxRetries: 0, signal: stop.signal });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    stop.abort();
    await expect(running).rejects.toThrow();
  });
});
