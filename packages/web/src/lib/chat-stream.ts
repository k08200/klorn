/**
 * The Assistant panel's turn stream (chat-assistant.md §5.4, §9; API: §12 A1).
 *
 * POST …/messages with `Accept: text/event-stream` answers with the turn's
 * events as SSE frames (`id: <seq>` / `event: <type>` / `data: <json>`),
 * ending with `done` (or `error` when no reply was produced). When the stream
 * drops before `done` — a flaky network, a proxy timeout — the client
 * reconnects to GET …/turn/events?after=<last seq>, which replays what it
 * missed and then stays live. A server with CHAT_STEPS_ENABLED off answers
 * the same POST with the plain JSON body; that is returned as the `done`.
 *
 * No React and no app imports (the network pieces are injected), so the api
 * vitest suite can drive it with a fake fetch.
 */

import type {
  ChatDoneEventData,
  ChatSendMessageRequest,
  ChatTurnEvent,
  ChatTurnEventFrame,
} from "@klorn/contract";

const KNOWN_EVENTS: ReadonlySet<ChatTurnEvent["type"]> = new Set([
  "step.start",
  "step.end",
  "sources",
  "card",
  "done",
  "error",
]);

/** One SSE block (the lines between blank lines) as a frame, or null to skip it. */
export function parseSseBlock(block: string): ChatTurnEventFrame | null {
  let seq: number | null = null;
  let type: string | null = null;
  const data: string[] = [];
  for (const raw of block.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    // A comment (the server's `: ping` keep-alive) or an empty line.
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "id") {
      const n = Number.parseInt(value, 10);
      if (Number.isFinite(n) && n >= 0) seq = n;
    } else if (field === "event") {
      type = value;
    } else if (field === "data") {
      data.push(value);
    }
  }
  if (seq === null || type === null || !KNOWN_EVENTS.has(type as ChatTurnEvent["type"])) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(data.join("\n"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  return { seq, event: { type, data: payload } as ChatTurnEvent };
}

/** Buffers chunks as they arrive and hands back every complete frame. */
export function createSseParser(): { push: (chunk: string) => ChatTurnEventFrame[] } {
  let buffer = "";
  return {
    push(chunk) {
      buffer += chunk.replace(/\r\n/g, "\n");
      const frames: ChatTurnEventFrame[] = [];
      let end = buffer.indexOf("\n\n");
      while (end !== -1) {
        const frame = parseSseBlock(buffer.slice(0, end));
        if (frame) frames.push(frame);
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf("\n\n");
      }
      return frames;
    },
  };
}

/** The turn ended in an `error` event (no reply was produced). */
export class ChatTurnStreamError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Chat turn failed: ${code}`);
    this.name = "ChatTurnStreamError";
    this.code = code;
  }
}

export interface StreamTurnDeps {
  fetch: typeof fetch;
  /** API origin ("" for same-origin). */
  base: string;
  /** Auth and language headers, read per request (a token can rotate mid-turn). */
  headers: () => Record<string, string>;
  sleep?: (ms: number) => Promise<void>;
}

export interface StreamTurnOptions {
  conversationId: string;
  body: ChatSendMessageRequest;
  /** Every frame, in order, deduplicated by seq across reconnects. */
  onFrame?: (frame: ChatTurnEventFrame) => void;
  /** The stream dropped and the client is reconnecting (attempt 1…n). */
  onReconnect?: (attempt: number) => void;
}

/** Back-off before each reconnect; its length is the number of attempts. */
export const RECONNECT_DELAYS_MS = [500, 1_000, 2_000] as const;

/**
 * Sends one question and follows its turn to the end. Resolves with the
 * `done` payload, or null when the stream could not be followed to its end
 * (every reconnect failed, or the replay window closed) — the caller then
 * re-reads the thread, where the persisted reply is. Rejects with the API's
 * error (`API <status>: <body>`, as apiFetch does) when the POST itself was
 * refused, and with ChatTurnStreamError on an `error` event.
 */
export async function streamTurn(
  options: StreamTurnOptions,
  deps: StreamTurnDeps,
): Promise<ChatDoneEventData | null> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const path = `/api/chat/conversations/${encodeURIComponent(options.conversationId)}`;
  let lastSeq = 0;
  let result: { done: ChatDoneEventData } | null = null;

  const consume = async (res: Response): Promise<void> => {
    if (!res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser();
    for (;;) {
      const { value, done } = await reader.read();
      const frames = parser.push(done ? decoder.decode() : decoder.decode(value, { stream: true }));
      for (const frame of frames) {
        if (frame.seq <= lastSeq) continue;
        lastSeq = frame.seq;
        options.onFrame?.(frame);
        if (frame.event.type === "done") {
          result = { done: frame.event.data };
        } else if (frame.event.type === "error") {
          throw new ChatTurnStreamError(frame.event.data.code);
        }
      }
      if (done || result) {
        if (result) void reader.cancel().catch(() => {});
        return;
      }
    }
  };

  const res = await deps.fetch(`${deps.base}${path}/messages`, {
    method: "POST",
    headers: { ...deps.headers(), "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(options.body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`API ${res.status}: ${text}`);
  }
  // Steps closed on the server: the old JSON body is the whole answer.
  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const body = (await res.json()) as Omit<ChatDoneEventData, "messageId">;
    return { ...body, messageId: null };
  }
  try {
    await consume(res);
  } catch (err) {
    if (err instanceof ChatTurnStreamError) throw err;
    // A dropped connection: fall through to the reconnects.
  }
  if (result) return (result as { done: ChatDoneEventData }).done;

  for (let attempt = 1; attempt <= RECONNECT_DELAYS_MS.length; attempt++) {
    options.onReconnect?.(attempt);
    await sleep(RECONNECT_DELAYS_MS[attempt - 1]);
    let replay: Response;
    try {
      replay = await deps.fetch(`${deps.base}${path}/turn/events?after=${lastSeq}`, {
        headers: { ...deps.headers(), Accept: "text/event-stream" },
      });
    } catch {
      continue;
    }
    // 204: nothing left to replay (the turn ended and its window closed).
    if (replay.status === 204 || replay.status === 404) return null;
    if (!replay.ok) continue;
    try {
      await consume(replay);
    } catch (err) {
      if (err instanceof ChatTurnStreamError) throw err;
    }
    if (result) return (result as { done: ChatDoneEventData }).done;
  }
  return null;
}
