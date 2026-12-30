/**
 * An own-key sort through each provider's real adapter, against a local server
 * that answers in that provider's own format. Only the host is changed: the SDK
 * or adapter, createCompletion, the facts step and the route are the real ones.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => {
  const nothing = async () => [];
  const table = new Proxy({}, { get: () => nothing });
  const prisma = new Proxy(
    { $queryRaw: nothing, $executeRaw: async () => 1 } as Record<string, unknown>,
    { get: (target, key) => target[String(key)] ?? table },
  );
  return { prisma, db: prisma };
});

import { JSON_RESPONSE_TOOL } from "../providers/anthropic-native.js";
import { playgroundRoutes } from "../routes/playground.js";

const KEY = "sk-visitor-key-do-not-leak-1234567890";
const FACTS = {
  asks: [{ kind: "reply", object: "sign", due: null, evidence: "sign the contract" }],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [],
  kind: "work_thread",
  ambiguous: false,
};
const JSON_FACTS = JSON.stringify(FACTS);

type Provider = "anthropic" | "openai" | "gemini";
interface Reply {
  status: number;
  body: unknown;
}
/** One provider's formats: a good answer, a cut-off one, an empty one, and its errors. */
interface Dialect {
  model: string;
  keyOf(req: IncomingMessage): unknown;
  good(text: string): unknown;
  truncated: unknown;
  empty: unknown;
  error(status: number, message: string): unknown;
  noCredit: Reply;
}

const claude = (content: unknown[], stop_reason: string) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content,
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10 },
});
const gpt = (content: string | null, finish_reason: string) => ({
  id: "c1",
  object: "chat.completion",
  created: 1,
  model: "gpt-6-luna",
  choices: [{ index: 0, finish_reason, message: { role: "assistant", content, refusal: null } }],
  usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
});
const google = (parts: unknown[] | undefined, finishReason: string) => ({
  candidates: [{ content: parts && { parts }, finishReason }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
});

const DIALECTS: Record<Provider, Dialect> = {
  anthropic: {
    model: "claude-opus-5-5",
    // SDK v1 sends the key as a bearer token.
    keyOf: (req) => String(req.headers.authorization).replace("Bearer ", ""),
    good: (text) =>
      claude(
        [{ type: "tool_use", id: "t1", name: JSON_RESPONSE_TOOL, input: JSON.parse(text) }],
        "tool_use",
      ),
    truncated: claude([{ type: "text", text: JSON_FACTS.slice(0, 40) }], "max_tokens"),
    empty: claude([], "end_turn"),
    error: (_status, message) => ({ type: "error", error: { type: "error", message } }),
    noCredit: {
      status: 400,
      body: {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "Your credit balance is too low to access the Anthropic API.",
        },
      },
    },
  },
  openai: {
    model: "gpt-6-luna",
    keyOf: (req) => String(req.headers.authorization).replace("Bearer ", ""),
    good: (text) => gpt(text, "stop"),
    truncated: gpt(JSON_FACTS.slice(0, 40), "length"),
    empty: gpt("", "length"),
    error: (_status, message) => ({ error: { message, type: "error", code: null } }),
    noCredit: {
      status: 429,
      body: {
        error: {
          message: "You exceeded your current quota, please check your plan and billing details.",
          type: "insufficient_quota",
          code: "insufficient_quota",
        },
      },
    },
  },
  gemini: {
    model: "gemini-3.8-flash",
    keyOf: (req) => req.headers["x-goog-api-key"],
    good: (text) => google([{ text }], "STOP"),
    truncated: google([{ text: JSON_FACTS.slice(0, 40) }], "MAX_TOKENS"),
    empty: google(undefined, "MAX_TOKENS"),
    error: (status, message) => ({ error: { code: status, message, status: "ERROR" } }),
    noCredit: {
      status: 429,
      body: { error: { code: 429, message: "Quota exceeded.", status: "RESOURCE_EXHAUSTED" } },
    },
  },
};

let server: Server;
let handle: (req: IncomingMessage, res: ServerResponse) => void;
let seen: Array<{ req: IncomingMessage; body: Record<string, unknown> }> = [];
let logged: string[] = [];
const send = (res: ServerResponse, { status, body }: Reply) => {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};
const always = (reply: Reply) => {
  handle = (_req, res) => send(res, reply);
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => {
      text += chunk;
    });
    req.on("end", () => {
      seen.push({ req, body: JSON.parse(text) as Record<string, unknown> });
      handle(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return realFetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  vi.stubEnv("PLAYGROUND_FACTS_ENABLED", "true");
  seen = [];
  logged = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logged.push(args.map(String).join(" "));
    });
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function sort(provider: Provider) {
  const app = Fastify();
  await app.register(playgroundRoutes, { prefix: "/api/playground" });
  const res = await app.inject({
    method: "POST",
    url: "/api/playground/classify",
    payload: {
      from: "Dana <dana@a.example>",
      subject: "Contract",
      snippet: "Could you sign the contract?",
      provider,
      apiKey: KEY,
      model: DIALECTS[provider].model,
    },
  });
  await app.close();
  expect(res.body + logged.join("\n")).not.toContain(KEY);
  return res;
}

describe.each(["anthropic", "openai", "gemini"] as const)("%s, through its own adapter", (name) => {
  const dialect = DIALECTS[name];

  it("sorts on the visitor's key and names the model", async () => {
    always({ status: 200, body: dialect.good(JSON_FACTS) });
    const res = await sort(name);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ engine: "facts", tier: "QUEUE", model: dialect.model });
    expect(seen).toHaveLength(1);
    expect(dialect.keyOf(seen[0].req)).toBe(KEY);
  });

  it.each([
    ["cut off", dialect.truncated],
    ["empty", dialect.empty],
  ])("an answer that is %s: no lane, and it says which model", async (_what, body) => {
    always({ status: 200, body });
    const res = await sort(name);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "model_unreadable", model: dialect.model });
    expect(seen.length).toBeLessThanOrEqual(4);
  });

  it.each([
    ["a wrong key", { status: 401, body: dialect.error(401, "invalid key given") }, "invalid key"],
    ["too many requests", { status: 429, body: dialect.error(429, "slow down") }, "slow down"],
    ["no credit", dialect.noCredit, /credit|quota/i],
  ])("%s: the provider's words, after one call", async (_what, reply, words) => {
    always(reply);
    const res = await sort(name);
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe("model_failed");
    expect(res.json().detail).toMatch(words);
    expect(seen).toHaveLength(1);
  });

  it("no answer in time: says so, and hangs up so that the visitor stops paying", async () => {
    const stop = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(stop.signal);
    const hungUp = vi.fn();
    handle = (_req, res) => {
      res.on("close", hungUp);
      stop.abort();
    };
    const res = await sort(name);
    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: "model_timeout" });
    await vi.waitFor(() => expect(hungUp).toHaveBeenCalled());
    expect(seen).toHaveLength(1);
  });
});
