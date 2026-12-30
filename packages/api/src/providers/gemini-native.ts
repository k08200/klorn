/**
 * Gemini native-API adapter — minimal OpenAI-chat-completions shim.
 *
 * Google's OpenAI-compatible endpoint requires `Authorization: Bearer` auth,
 * which rejects Google's newer `AQ.`-prefix keys ("Multiple authentication
 * credentials received"). The native generativelanguage.googleapis.com API
 * accepts those keys via its own `x-goog-api-key` header, so we call it
 * directly and translate the response into the subset of the OpenAI
 * chat.completions shape that createCompletion + chat.ts consume.
 *
 * Scope is intentionally narrow — only what Eve's chat/briefing paths call:
 *   - non-streaming responses with a string content
 *   - streaming responses as AsyncIterable of chunks with `delta.content`
 *   - no tool / function calls (the caller falls back to tool-less mode for
 *     this provider — see createCompletion failover)
 */

import type OpenAI from "openai";
import { CLOUD_LLM_TIMEOUT_MS, llmRequestTimeoutMs } from "../llm/llm-timeout.js";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

interface GeminiChatParams {
  model: string;
  messages: Array<{ role: string; content: string | unknown }>;
  stream?: boolean;
  max_tokens?: number;
  temperature?: number;
  /** Ends the request, and the reading of its answer, when the caller stops waiting. */
  signal?: AbortSignal | undefined;
}

interface GeminiPart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[]; role?: string };
  finishReason?: string;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    /** Implicit-cache hits (Gemini 2.5+). Absent on cache miss / older models. */
    cachedContentTokenCount?: number;
  };
}

/** Convert an OpenAI chat message array into Gemini's `contents` array. */
function toGeminiContents(messages: GeminiChatParams["messages"]): {
  systemInstruction: { parts: Array<{ text: string }> } | undefined;
  contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }>;
} {
  const systemTexts: string[] = [];
  const contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }> = [];

  for (const m of messages) {
    if (m.role === "system") {
      systemTexts.push(contentToText(m.content));
      continue;
    }
    // Gemini only understands "user" and "model" roles; collapse assistant/tool into model
    const role: "user" | "model" = m.role === "user" ? "user" : "model";
    contents.push({ role, parts: contentToGeminiParts(m.content) });
  }

  const systemInstruction = systemTexts.length
    ? { parts: [{ text: systemTexts.join("\n\n") }] }
    : undefined;
  return { systemInstruction, contents };
}

function contentToText(content: string | unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return JSON.stringify(content);
}

function contentToGeminiParts(content: string | unknown): GeminiPart[] {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [{ text: JSON.stringify(content) }];

  const parts: GeminiPart[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const typed = part as {
      type?: string;
      text?: unknown;
      image_url?: { url?: unknown };
    };
    if (typed.type === "text" && typeof typed.text === "string") {
      parts.push({ text: typed.text });
      continue;
    }
    if (typed.type === "image_url" && typeof typed.image_url?.url === "string") {
      const inline = dataUrlToInlineData(typed.image_url.url);
      if (inline) parts.push({ inlineData: inline });
    }
  }
  return parts.length > 0 ? parts : [{ text: JSON.stringify(content) }];
}

function dataUrlToInlineData(url: string): GeminiPart["inlineData"] | null {
  const match = url.match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

/**
 * The request URL — deliberately credential-free.
 *
 * This used to carry `?key=<apiKey>`, which leaks by default: Sentry's fetch
 * breadcrumb stores the raw query string in `data["http.query"]` and the fetch
 * span records both `url.full` and `url.query`, so a BYOK key rode out on any
 * captured error from this path. The key now travels in `x-goog-api-key` —
 * Google's documented header for this API, and unlike the OpenAI-compatible
 * endpoint's `Authorization: Bearer` it accepts the `AQ.`-prefix keys this
 * adapter exists for. security/sentry-scrub.ts scrubs the Sentry side too;
 * this is the half that keeps the key out of logs we do not control.
 */
function buildUrl(model: string, streaming: boolean): string {
  const method = streaming ? "streamGenerateContent" : "generateContent";
  const base = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:${method}`;
  return streaming ? `${base}?alt=sse` : base;
}

async function callGemini(
  params: GeminiChatParams,
  apiKey: string,
  streaming: boolean,
): Promise<Response> {
  const { systemInstruction, contents } = toGeminiContents(params.messages);
  const body: Record<string, unknown> = { contents };
  if (systemInstruction) body.systemInstruction = systemInstruction;
  const generationConfig: Record<string, unknown> = {};
  if (params.max_tokens) generationConfig.maxOutputTokens = params.max_tokens;
  if (params.temperature !== undefined) generationConfig.temperature = params.temperature;
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

  // Bounded until the response starts (streaming bodies may run longer), like
  // the OpenAI SDK's timeout; the message reads as a connection error.
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("Gemini request timed out")),
    llmRequestTimeoutMs(CLOUD_LLM_TIMEOUT_MS),
  );
  let res: Response;
  try {
    res = await fetch(buildUrl(params.model, streaming), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: params.signal
        ? AbortSignal.any([controller.signal, params.signal])
        : controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // NAMED on purpose: the reply/draft routes surface `err.name` to the
    // user, and a bare `Error` told the founder nothing for a day
    // (2026-08-10). The message keeps the body for the playground and the
    // offline CLIs; it can quote the request, so Sentry and the log get
    // llmFailureFacts instead, which read `code` ("RESOURCE_EXHAUSTED") to
    // tell a quota 429 from a rate 429.
    const err = new Error(`Gemini ${res.status}: ${text || "(no body)"}`) as Error & {
      status: number;
      code?: string;
    };
    err.name = `GeminiHttp${res.status}Error`;
    err.status = res.status;
    const code = geminiErrorStatus(text);
    if (code !== null) err.code = code;
    throw err;
  }

  return res;
}

/**
 * The machine-readable status of a Gemini error body
 * (`{"error":{"code":429,"status":"RESOURCE_EXHAUSTED",…}}`, or that inside a
 * one-element array from the streaming endpoint), or null.
 */
export function geminiErrorStatus(body: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const envelope = Array.isArray(parsed) ? parsed[0] : parsed;
  const status = (envelope as { error?: { status?: unknown } } | null)?.error?.status;
  return typeof status === "string" ? status : null;
}

function extractText(data: GeminiResponse): string {
  const parts = data.candidates?.[0]?.content?.parts;
  if (!parts) return "";
  return parts
    .map((p) => p.text || "")
    .filter(Boolean)
    .join("");
}

/** Non-streaming completion — returns an OpenAI-shape ChatCompletion. */
export async function createCompletionNonStreaming(
  params: GeminiChatParams,
  apiKey: string,
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  const res = await callGemini(params, apiKey, false);
  const data = (await res.json()) as GeminiResponse;
  const text = extractText(data);

  return {
    id: `gemini-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text,
          refusal: null,
        },
        finish_reason: "stop",
        logprobs: null,
      },
    ],
    usage: {
      prompt_tokens: data.usageMetadata?.promptTokenCount ?? 0,
      completion_tokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      total_tokens: data.usageMetadata?.totalTokenCount ?? 0,
      // OpenAI-shape cache detail so the usage ledger records real hit rates.
      prompt_tokens_details: {
        cached_tokens: data.usageMetadata?.cachedContentTokenCount ?? 0,
      },
    },
  } as unknown as OpenAI.Chat.Completions.ChatCompletion;
}

/**
 * Streaming completion — yields OpenAI-shape chunks with `delta.content`.
 * Gemini streams Server-Sent Events where each event is a full GeminiResponse
 * with only the incremental text in `candidates[].content.parts[].text`.
 */
export async function* createCompletionStreaming(
  params: GeminiChatParams,
  apiKey: string,
): AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const res = await callGemini(params, apiKey, true);
  if (!res.body) return;

  const decoder = new TextDecoder();
  let buffer = "";
  const reader = res.body.getReader();
  const id = `gemini-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by blank line
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 2);
      if (!frame.startsWith("data:")) continue;
      const json = frame.slice(5).trim();
      if (!json || json === "[DONE]") continue;
      let parsed: GeminiResponse;
      try {
        parsed = JSON.parse(json);
      } catch {
        continue;
      }
      const text = extractText(parsed);
      if (!text) continue;
      yield {
        id,
        object: "chat.completion.chunk",
        created,
        model: params.model,
        choices: [
          {
            index: 0,
            delta: { content: text, role: "assistant" },
            finish_reason: null,
            logprobs: null,
          },
        ],
      } as unknown as OpenAI.Chat.Completions.ChatCompletionChunk;
    }
  }

  // Final chunk with finish_reason
  yield {
    id,
    object: "chat.completion.chunk",
    created,
    model: params.model,
    choices: [{ index: 0, delta: {}, finish_reason: "stop", logprobs: null }],
  } as unknown as OpenAI.Chat.Completions.ChatCompletionChunk;
}
