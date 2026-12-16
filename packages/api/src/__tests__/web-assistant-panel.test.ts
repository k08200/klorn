/**
 * The Assistant panel (CHAT_PANEL_V2, chat-assistant.md §12 B1–B3) — the pure
 * rules behind packages/web/src/components/assistant: the SSE turn stream
 * (parsing, reconnect, the JSON fallback), the step trace, citations and
 * sources, Chats (history), context chips, the per-conversation turn store,
 * the draft edit's PATCH body, and the /chat route's flag gate. Run from the
 * api suite because the web package has no unit-test runner.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatSource, ChatTurnEventFrame } from "@klorn/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyTurnFrame,
  getPanelSession,
  markPanelViewing,
  NEW_CHAT_KEY,
  newLiveTurn,
  panelViewers,
  rekeyNewTurn,
  resetPanelSession,
  selectionFromStorage,
  turnKey,
  updatePanelSession,
  withFlag,
  withTurn,
} from "../../../web/src/lib/assistant-panel-store";
import { sendDraftPatch } from "../../../web/src/lib/chat-action-model";
import {
  citationNumbers,
  orderedSources,
  senderName,
  sourceHref,
  sourceRow,
  storedSources,
} from "../../../web/src/lib/chat-citations";
import {
  activeContext,
  contextBody,
  contextKey,
  MAX_CONTEXT_EMAILS,
} from "../../../web/src/lib/chat-context";
import { CHAT_FEATURES_OFF, readChatFeatures } from "../../../web/src/lib/chat-features";
import {
  AUTO_TITLE_MAX_CHARS,
  autoTitle,
  chatGroupOf,
  cleanTitle,
  conversationsPath,
  groupChats,
  mergePages,
} from "../../../web/src/lib/chat-history";
import { blocksText, parseInline, parseMarkdown } from "../../../web/src/lib/chat-markdown";
import {
  announcedEdge,
  applyStepEvent,
  formatTenths,
  isStalled,
  STALL_MS,
  storedSteps,
  type TraceStep,
  traceSummary,
} from "../../../web/src/lib/chat-step-model";
import {
  ChatTurnStreamError,
  createSseParser,
  parseSseBlock,
  RECONNECT_DELAYS_MS,
  streamTurn,
} from "../../../web/src/lib/chat-stream";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { autoTitle as serverAutoTitle } from "../agentcore/chat-title.js";

const WEB = join(__dirname, "../../../web/src");
const source = (path: string) => readFileSync(join(WEB, path), "utf8");

// --------------------------------------------------------------- SSE stream

const frame = (seq: number, type: string, data: unknown) =>
  `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

const DONE = {
  reply: "Here [S1].",
  eventDraft: null,
  pendingActionIds: [],
  messageId: "m1",
};

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}

/**
 * A stream that delivers `chunks` and then fails like a dropped connection.
 * Pull-based: erroring in `start` would discard the queued chunks (Streams
 * spec), so the error comes on the read after the last chunk.
 */
function droppedResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next === undefined) controller.error(new TypeError("network error"));
      else controller.enqueue(encoder.encode(next));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function deps(responses: Response[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new TypeError("no more responses");
    return next;
  });
  return {
    calls,
    deps: {
      fetch: fetchMock as unknown as typeof fetch,
      base: "https://api.test",
      headers: () => ({ Authorization: "Bearer t" }),
      sleep: vi.fn(async () => {}),
    },
  };
}

const ASK = { conversationId: "c1", body: { text: "hi", cards: ["mailAction"] } };

describe("SSE parsing", () => {
  it("reads id / event / data, skips comments and unknown events", () => {
    expect(parseSseBlock('id: 3\nevent: step.end\ndata: {"id":"t1","ms":12}')).toEqual({
      seq: 3,
      event: { type: "step.end", data: { id: "t1", ms: 12 } },
    });
    expect(parseSseBlock(": ping")).toBeNull();
    expect(parseSseBlock('id: 4\nevent: text.delta\ndata: {"v":"x"}')).toBeNull();
    expect(parseSseBlock("id: 5\nevent: done\ndata: not json")).toBeNull();
    expect(parseSseBlock('event: done\ndata: {"a":1}')).toBeNull();
  });

  it("joins multi-line data and tolerates CRLF", () => {
    expect(parseSseBlock('id: 1\r\nevent: error\r\ndata: {"code":\r\ndata: "X"}')).toEqual({
      seq: 1,
      event: { type: "error", data: { code: "X" } },
    });
  });

  it("buffers frames split across chunks", () => {
    const parser = createSseParser();
    const text = frame(1, "step.start", { id: "t1", kind: "search", label: "S" }) + ": ping\n\n";
    expect(parser.push(text.slice(0, 20))).toEqual([]);
    const frames = parser.push(text.slice(20));
    expect(frames.map((f) => f.seq)).toEqual([1]);
  });
});

describe("streamTurn", () => {
  it("follows the stream to done, reporting every frame once", async () => {
    const { deps: d, calls } = deps([
      sseResponse([
        frame(1, "step.start", { id: "t1", kind: "search", label: "Searched mail" }),
        frame(2, "step.end", { id: "t1", count: 6, ms: 300 }),
        frame(3, "done", DONE),
      ]),
    ]);
    const seen: ChatTurnEventFrame[] = [];
    const done = await streamTurn({ ...ASK, onFrame: (f) => seen.push(f) }, d);
    expect(done).toEqual(DONE);
    expect(seen.map((f) => f.event.type)).toEqual(["step.start", "step.end", "done"]);
    expect(calls[0].url).toBe("https://api.test/api/chat/conversations/c1/messages");
    expect((calls[0].init?.headers as Record<string, string>).Accept).toBe("text/event-stream");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(ASK.body);
  });

  it("a server with steps off answers JSON: that body is the done", async () => {
    const { deps: d } = deps([
      new Response(JSON.stringify({ reply: "ok", eventDraft: null, pendingActionIds: [] }), {
        headers: { "content-type": "application/json" },
      }),
    ]);
    expect(await streamTurn(ASK, d)).toEqual({
      reply: "ok",
      eventDraft: null,
      pendingActionIds: [],
      messageId: null,
    });
  });

  it("a refused POST rejects with apiFetch's error text (409 stays recognisable)", async () => {
    const { deps: d } = deps([new Response('{"code":"TURN_IN_FLIGHT"}', { status: 409 })]);
    await expect(streamTurn(ASK, d)).rejects.toThrow(/^API 409: /);
  });

  it("an error event rejects with its code", async () => {
    const { deps: d } = deps([sseResponse([frame(1, "error", { code: "TURN_FAILED" })])]);
    const err = await streamTurn(ASK, d).catch((e) => e);
    expect(err).toBeInstanceOf(ChatTurnStreamError);
    expect(err.code).toBe("TURN_FAILED");
  });

  it("a dropped stream reconnects after the last seq and dedupes replayed frames", async () => {
    const { deps: d, calls } = deps([
      droppedResponse([frame(1, "step.start", { id: "t1", kind: "read", label: "Read" })]),
      sseResponse([
        frame(1, "step.start", { id: "t1", kind: "read", label: "Read" }),
        frame(2, "step.end", { id: "t1", ms: 10 }),
        frame(3, "done", DONE),
      ]),
    ]);
    const seen: number[] = [];
    const reconnects: number[] = [];
    const done = await streamTurn(
      { ...ASK, onFrame: (f) => seen.push(f.seq), onReconnect: (n) => reconnects.push(n) },
      d,
    );
    expect(done).toEqual(DONE);
    expect(seen).toEqual([1, 2, 3]);
    expect(reconnects).toEqual([1]);
    expect(calls[1].url).toBe("https://api.test/api/chat/conversations/c1/turn/events?after=1");
  });

  it("gives up (null) when the replay is gone, or after every reconnect fails", async () => {
    const gone = deps([sseResponse([]), new Response(null, { status: 204 })]);
    expect(await streamTurn(ASK, gone.deps)).toBeNull();

    const down = deps([sseResponse([])]);
    expect(await streamTurn(ASK, down.deps)).toBeNull();
    expect(down.deps.sleep).toHaveBeenCalledTimes(RECONNECT_DELAYS_MS.length);
  });
});

// --------------------------------------------------------------- step trace

describe("step trace", () => {
  const start = (id: string, kind: string, extra: object = {}) =>
    ({ type: "step.start", data: { id, kind, label: "x", ...extra } }) as const;

  it("builds steps from start / end events; an unknown kind reads as other", () => {
    let steps: TraceStep[] = [];
    steps = applyStepEvent(steps, start("t1", "search", { account: "work@x" }) as never);
    steps = applyStepEvent(steps, start("t2", "tool_xyz") as never);
    steps = applyStepEvent(steps, { type: "step.end", data: { id: "t1", count: 6, ms: 1200 } });
    expect(steps).toEqual([
      { id: "t1", kind: "search", account: "work@x", done: true, count: 6, ms: 1200 },
      { id: "t2", kind: "other", done: false },
    ]);
    // A replayed start does not duplicate the line.
    expect(applyStepEvent(steps, start("t1", "search") as never)).toHaveLength(2);
  });

  it("folds to found · read · seconds, counting inboxes when more than one", () => {
    const steps = storedSteps({
      steps: [
        { id: "t1", kind: "search", label: "", count: 6, ms: 1500, account: "a@x" },
        { id: "t2", kind: "read_thread", label: "", count: 4, ms: 1200, account: "b@x" },
        { id: "t3", kind: "read", label: "", ms: 1500 },
        { bogus: true },
      ],
    });
    expect(steps).toHaveLength(3);
    expect(traceSummary(steps)).toEqual({ found: 6, read: 2, accounts: 2, tenths: 42 });
    expect(formatTenths(42)).toBe("4.2");
    expect(formatTenths(3)).toBe("0.3");
    expect(storedSteps(null)).toEqual([]);
    expect(storedSteps({ steps: "x" })).toEqual([]);
  });

  it("says it is still working only after 15 s without a step", () => {
    expect(isStalled(0, STALL_MS - 1)).toBe(false);
    expect(isStalled(0, STALL_MS)).toBe(true);
  });

  it("announces only a step starting or ending", () => {
    const a: TraceStep = { id: "t1", kind: "search", done: false };
    expect(announcedEdge([], [a])).toEqual({ step: a, edge: "start" });
    const ended = { ...a, done: true, ms: 1 };
    expect(announcedEdge([a], [ended])).toEqual({ step: ended, edge: "end" });
    expect(announcedEdge([ended], [ended])).toBeNull();
  });
});

// ---------------------------------------------------------------- citations

const src = (ref: string, extra: Partial<ChatSource> = {}): ChatSource => ({
  ref,
  emailId: `e-${ref}`,
  threadId: null,
  account: null,
  from: `Jihoon Park <jh@acme.example>`,
  subject: `Subject ${ref}`,
  date: "2026-12-14T09:00:00.000Z",
  cited: true,
  ...extra,
});

describe("citations and sources", () => {
  it("numbers cited refs by first appearance, skipping refs it does not hold", () => {
    const sources = [src("S1"), src("S2"), src("S3", { cited: false })];
    const numbers = citationNumbers("B [S2] then A [S1] and [S2] again, ghost [S9]", sources);
    expect([...numbers]).toEqual([
      ["S2", 1],
      ["S1", 2],
    ]);
    const entries = orderedSources(sources, numbers);
    expect(entries.map((e) => [e.source.ref, e.n])).toEqual([
      ["S2", 1],
      ["S1", 2],
      ["S3", null],
    ]);
  });

  it("the row shows three chips and folds the rest into +N", () => {
    const entries = ["S1", "S2", "S3", "S4", "S5"].map((ref, i) => ({
      source: src(ref),
      n: i + 1,
    }));
    const row = sourceRow(entries);
    expect(row.chips).toHaveLength(3);
    expect(row.more).toBe(2);
    expect(sourceRow(entries.slice(0, 2)).more).toBe(0);
  });

  it("reads sources defensively and opens them in Mail's reader", () => {
    expect(storedSources({ sources: [src("S1"), { ref: 1 }, null] })).toHaveLength(1);
    expect(storedSources(undefined)).toEqual([]);
    expect(sourceHref(src("S1", { emailId: "a/b c" }))).toBe("/email/a%2Fb%20c");
    expect(senderName("Jihoon Park <jh@acme.example>")).toBe("Jihoon Park");
    expect(senderName("<jh@acme.example>")).toBe("jh@acme.example");
    expect(senderName('"Kim, Ana" <ana@x.io>')).toBe("Kim, Ana");
  });

  it("markdown parses [S1] as a citation, not a link, and copies without it", () => {
    expect(parseInline("Due Friday [S1].")).toEqual([
      { t: "text", v: "Due Friday " },
      { t: "cite", ref: "S1" },
      { t: "text", v: "." },
    ]);
    expect(parseInline("[S01]")).toEqual([{ t: "cite", ref: "S1" }]);
    // A real link whose text happens to look like a ref stays a link.
    expect(parseInline("[S1](https://x.io)")[0]).toMatchObject({ t: "link" });
    // Inside code it is text.
    expect(parseInline("`[S1]`")).toEqual([{ t: "code", v: "[S1]" }]);
    expect(blocksText(parseMarkdown("Due Friday [S1]."))).toBe("Due Friday .");
  });

  it("without a citation renderer the legacy chat shows the token as written", () => {
    const md = source("components/chat-markdown.tsx");
    expect(md).toContain('case "cite":');
    expect(md).toContain("renderCitation ? renderCitation(node.ref, i) : `[${node.ref}]`");
  });
});

// --------------------------------------------------------------------- Chats

describe("Chats (history)", () => {
  it("auto title matches the server's rule exactly", () => {
    for (const text of [
      "  What did   Acme\nsay about pricing?  ",
      "a".repeat(80),
      `${"가".repeat(59)}😀😀`,
      "",
    ]) {
      expect(autoTitle(text)).toBe(serverAutoTitle(text));
    }
    expect(AUTO_TITLE_MAX_CHARS).toBe(60);
  });

  it("a rename must be 1–120 characters after trimming", () => {
    expect(cleanTitle("  Q1  pricing ")).toBe("Q1 pricing");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("x".repeat(121))).toBeNull();
    expect(cleanTitle("x".repeat(120))).toHaveLength(120);
  });

  it("groups pinned, today, previous 7 days and older", () => {
    const now = new Date(2026, 11, 15, 15, 0, 0);
    const at = (d: Date) => d.toISOString();
    const conv = (id: string, updated: Date, pinned = false) => ({
      id,
      title: id,
      pinned,
      updatedAt: at(updated),
    });
    const list = [
      conv("p", new Date(2026, 0, 1), true),
      conv("t", new Date(2026, 11, 15, 0, 5)),
      conv("w", new Date(2026, 11, 9, 12)),
      conv("o", new Date(2026, 11, 8, 12)),
    ];
    expect(list.map((c) => chatGroupOf(c, now))).toEqual(["pinned", "today", "week", "older"]);
    expect(groupChats(list.slice(1, 2), now)).toEqual([{ group: "today", items: [list[1]] }]);
  });

  it("merges pages once per conversation and builds the list URL", () => {
    const a = { id: "a", title: null, pinned: false, updatedAt: "x" };
    const b = { id: "b", title: null, pinned: false, updatedAt: "x" };
    expect(mergePages([{ conversations: [a, b] }, { conversations: [b] }])).toEqual([a, b]);
    expect(conversationsPath("", null)).toBe("/api/chat/conversations");
    expect(conversationsPath(" acme & co ", "cur")).toBe(
      "/api/chat/conversations?q=acme+%26+co&cursor=cur",
    );
  });
});

// ------------------------------------------------------------------ context

describe("context chips", () => {
  it("sends only what the chip shows, in the API's context shape", () => {
    expect(contextBody(null)).toBeNull();
    expect(contextBody({ kind: "email", emailId: "e1", threadId: "t1" })).toEqual({
      emailId: "e1",
      threadId: "t1",
    });
    expect(contextBody({ kind: "thread", threadId: "t1" })).toEqual({ threadId: "t1" });
    expect(contextBody({ kind: "event", eventId: "ev" })).toEqual({ eventId: "ev" });
    expect(contextBody({ kind: "briefing" })).toEqual({ briefing: true });
    expect(contextBody({ kind: "emails", emailIds: ["a"] })).toEqual({ emailId: "a" });
    const many = Array.from({ length: 25 }, (_, i) => `e${i}`);
    expect(contextBody({ kind: "emails", emailIds: [...many, "e0"] })?.emailIds).toHaveLength(
      MAX_CONTEXT_EMAILS,
    );
  });

  it("a removed chip stays removed for that item only; a new item replaces it", () => {
    const first = { kind: "email", emailId: "e1" } as const;
    const second = { kind: "email", emailId: "e2" } as const;
    const dismissed = contextKey(first);
    expect(activeContext(first, dismissed)).toBeNull();
    expect(activeContext(second, dismissed)).toBe(second);
    expect(activeContext({ kind: "emails", emailIds: [] }, null)).toBeNull();
    expect(contextKey({ kind: "emails", emailIds: ["b", "a"] })).toBe(
      contextKey({ kind: "emails", emailIds: ["a", "b"] }),
    );
  });
});

// ---------------------------------------------------------------- the store

describe("panel store — turns per conversation", () => {
  afterEach(() => resetPanelSession());

  it("a new chat's turn moves to its conversation id once created", () => {
    const turn = newLiveTurn(null, "hi", 0, 1);
    const turns = withTurn({}, turnKey(null), turn);
    expect(Object.keys(turns)).toEqual([NEW_CHAT_KEY]);
    const rekeyed = rekeyNewTurn(turns, "c1");
    expect(Object.keys(rekeyed)).toEqual(["c1"]);
    expect(rekeyed.c1.conversationId).toBe("c1");
    expect(withTurn(rekeyed, "c1", null)).toEqual({});
  });

  it("frames update steps, sources and activity; the turn is streaming", () => {
    let turn = newLiveTurn("c1", "hi", 1, 0);
    turn = applyTurnFrame(
      turn,
      { seq: 1, event: { type: "step.start", data: { id: "t1", kind: "search", label: "" } } },
      50,
    );
    turn = applyTurnFrame(
      turn,
      { seq: 2, event: { type: "sources", data: { items: [src("S1")] } } },
      90,
    );
    expect(turn.phase).toBe("streaming");
    expect(turn.steps).toHaveLength(1);
    expect(turn.sources).toHaveLength(1);
    expect(turn.lastActivityAt).toBe(90);
  });

  it("state lives outside components; flags and viewers are tracked", () => {
    updatePanelSession({ input: "draft" });
    expect(getPanelSession().input).toBe("draft");
    expect(withFlag(withFlag({}, "a", true), "a", false)).toEqual({});
    const stop = markPanelViewing();
    expect(panelViewers()).toBe(1);
    stop();
    expect(panelViewers()).toBe(0);
  });

  it("restores only a plausible remembered conversation id", () => {
    expect(selectionFromStorage("ck_123-abc")).toEqual({ kind: "id", id: "ck_123-abc" });
    expect(selectionFromStorage(null)).toEqual({ kind: "latest" });
    expect(selectionFromStorage("../etc")).toEqual({ kind: "latest" });
  });
});

// --------------------------------------------------------- draft edit + flags

describe("draft edit (B3) and flags", () => {
  it("PATCHes only what changed, To and Subject trimmed", () => {
    const card = { to: "a@x.io", subject: "Re: Q1", body: "Hello" };
    expect(sendDraftPatch(card, { to: "a@x.io ", subject: "Re: Q1", body: "Hello" })).toEqual({});
    expect(sendDraftPatch(card, { to: "b@x.io", subject: " Re: Q2 ", body: "Hello!\n" })).toEqual({
      to: "b@x.io",
      subject: "Re: Q2",
      body: "Hello!\n",
    });
    expect(
      sendDraftPatch({ to: null, subject: null, body: null }, { to: "", subject: "", body: "" }),
    ).toEqual({});
  });

  it("an edit never approves: Send is withheld while the editor is open", () => {
    const cards = source("components/chat-action-cards.tsx");
    expect(cards).toContain("if (deciding || editing) return;");
    expect(cards).toContain('card.phase === "pending" && !editing');
    // The legacy chat renders cards without `editable`, so it never offers Edit.
    expect(source("app/chat/chat-view.tsx")).not.toContain("editable");
  });

  it("reads the features route strictly; anything else is off", () => {
    expect(readChatFeatures({ panelV2: true, steps: "true", sources: 1, draftEdit: true })).toEqual(
      {
        panelV2: true,
        steps: false,
        sources: false,
        draftEdit: true,
      },
    );
    expect(readChatFeatures(undefined)).toEqual(CHAT_FEATURES_OFF);
    expect(Object.values(CHAT_FEATURES_OFF).every((v) => v === false)).toBe(true);
  });

  it("/chat renders the panel only with CHAT_PANEL_V2, else the legacy chat", () => {
    const page = source("app/chat/page.tsx");
    expect(page).toContain("if (!features.panelV2) return <ChatView />;");
    expect(page).toContain('variant="page"');
  });

  it("the mount contract: open / onClose / context, closed renders nothing", () => {
    const panel = source("components/assistant/AssistantPanel.tsx");
    expect(panel).toContain("open: boolean;");
    expect(panel).toContain("onClose: () => void;");
    expect(panel).toContain("context?: AssistantContext | null;");
    expect(panel).toContain("if (!open) return null;");
    expect(source("components/assistant/index.ts")).toContain("export { AssistantPanel");
  });

  it("new assistant files use no retired design tokens", () => {
    const retired =
      /\b(?:text|bg|border|divide|ring|outline|from|to)-(?:ink-(?:strong|soft|mid|dim|muted)|line(?:-soft|-strong)?|surface-(?:hover|inset|raised)|accent-(?:light|muted|dim))\b/;
    for (const file of [
      "AssistantPanel.tsx",
      "composer.tsx",
      "history.tsx",
      "message.tsx",
      "sources.tsx",
      "step-trace.tsx",
      "thread.tsx",
    ]) {
      expect(source(`components/assistant/${file}`), file).not.toMatch(retired);
    }
  });
});

describe("panel i18n", () => {
  const prefixes = ["chat.step.", "chat.source.", "chat.context.", "chat.panel.", "chat.history."];
  const extra = [
    "chat.action.edit",
    "chat.action.saveEdit",
    "chat.action.cancelEdit",
    "chat.action.editFailed",
  ];
  const keysOf = (table: Record<string, string>) =>
    Object.keys(table)
      .filter((key) => prefixes.some((p) => key.startsWith(p)) || extra.includes(key))
      .sort();

  it("every panel string exists in en, ko and zh", () => {
    const enKeys = keysOf(en);
    expect(enKeys.length).toBeGreaterThan(70);
    expect(keysOf(ko)).toEqual(enKeys);
    expect(keysOf(zh)).toEqual(enKeys);
  });

  it("the history label is Chats (never History, which is Activity's view)", () => {
    expect(en["chat.history.title"]).toBe("Chats");
  });

  it("every step kind has a line, and no line names a tool", () => {
    for (const kind of ["search", "read", "read_thread", "calendar", "draft", "cleanup", "other"]) {
      for (const table of [en, ko, zh]) {
        const line = (table as Record<string, string>)[`chat.step.${kind}`];
        expect(line, kind).toBeTruthy();
        expect(line).not.toMatch(/list_emails|read_thread|read_email|propose_/);
      }
    }
  });
});
