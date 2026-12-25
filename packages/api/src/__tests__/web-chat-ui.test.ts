/**
 * Assistant chat web UI — the pure rules behind packages/web's chat page and
 * floating dock: the composer's autosize, the Markdown the assistant replies
 * in (and the links it may not carry), the mail-action approval cards, and the
 * turn store that keeps a turn alive across navigation and polls while the
 * server reports one in flight. Run from the api suite because the web package
 * has no unit-test runner.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  actionPhase,
  actionsPollInterval,
  chatActionCard,
  chatActionCards,
  pendingActionIdsOf,
} from "../../../web/src/lib/chat-action-model";
import {
  type Block,
  blocksText,
  type Inline,
  parseInline,
  parseMarkdown,
  safeHref,
} from "../../../web/src/lib/chat-markdown";
import {
  chatViewers,
  getChatSession,
  isAwaitingReply,
  markChatViewing,
  pendingEcho,
  resetChatSession,
  resolveActiveId,
  TURN_POLL_MS,
  turnPollInterval,
  updateChatSession,
} from "../../../web/src/lib/chat-turn-store";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import {
  autosizeStyle,
  composerMaxHeight,
  MAX_CAP_PX,
  MIN_CAP_PX,
} from "../../../web/src/lib/textarea-autosize";

describe("composer autosize", () => {
  it("takes the content's height below the cap, with no scrollbar", () => {
    expect(autosizeStyle(24, 300)).toEqual({ height: 24, overflowY: "hidden" });
    expect(autosizeStyle(96.4, 300)).toEqual({ height: 97, overflowY: "hidden" });
    expect(autosizeStyle(300, 300)).toEqual({ height: 300, overflowY: "hidden" });
  });

  it("stops at the cap and scrolls inside past it", () => {
    expect(autosizeStyle(900, 300)).toEqual({ height: 300, overflowY: "auto" });
  });

  it("an emptied composer (after send) shrinks back", () => {
    expect(autosizeStyle(0, 300).height).toBe(0);
    expect(autosizeStyle(-5, 300).height).toBe(0);
  });

  it("caps at 40% of the viewport, within a floor and a ceiling", () => {
    expect(composerMaxHeight(800)).toBe(320);
    expect(composerMaxHeight(200)).toBe(MIN_CAP_PX);
    expect(composerMaxHeight(4000)).toBe(MAX_CAP_PX);
    expect(composerMaxHeight(Number.NaN)).toBe(MIN_CAP_PX);
    expect(composerMaxHeight(0)).toBe(MIN_CAP_PX);
  });
});

const text = (v: string): Inline => ({ t: "text", v });

describe("chat markdown — blocks", () => {
  it("headings, with closing hashes dropped", () => {
    expect(parseMarkdown("# Title\n## Sub ##\n###### six")).toEqual([
      { t: "heading", level: 1, c: [text("Title")] },
      { t: "heading", level: 2, c: [text("Sub")] },
      { t: "heading", level: 6, c: [text("six")] },
    ]);
    // No space after the hashes: not a heading.
    expect(parseMarkdown("#hashtag")[0].t).toBe("para");
  });

  it("a paragraph keeps its line breaks", () => {
    expect(parseMarkdown("line one\nline two")).toEqual([
      { t: "para", c: [text("line one"), { t: "br" }, text("line two")] },
    ]);
  });

  it("blockquotes nest blocks, and their text copies without the marks", () => {
    const blocks = parseMarkdown("> **Subject:** Hi\n>\n> Thanks,\n> Kim");
    expect(blocks).toHaveLength(1);
    const quote = blocks[0] as Extract<Block, { t: "quote" }>;
    expect(quote.t).toBe("quote");
    expect(quote.c.map((b) => b.t)).toEqual(["para", "para"]);
    expect(blocksText(quote.c)).toBe("Subject: Hi\n\nThanks,\nKim");
  });

  it("GFM tables with alignment, escaped pipes and pipes in code", () => {
    const [table] = parseMarkdown(
      "| Name | Count | Note |\n|:-----|------:|:----:|\n| a \\| b | 2 | `x|y` |\n| c | 3 |",
    );
    expect(table.t).toBe("table");
    if (table.t !== "table") return;
    expect(table.align).toEqual(["left", "right", "center"]);
    expect(table.head).toEqual([[text("Name")], [text("Count")], [text("Note")]]);
    expect(table.rows[0]).toEqual([[text("a | b")], [text("2")], [{ t: "code", v: "x|y" }]]);
    // A short row is padded to the header's width.
    expect(table.rows[1]).toEqual([[text("c")], [text("3")], []]);
  });

  it("a pipe in prose without a delimiter row is not a table", () => {
    expect(parseMarkdown("a | b\nc | d")[0].t).toBe("para");
  });

  it("fenced code keeps its text verbatim, and an unclosed fence runs to the end", () => {
    expect(parseMarkdown("```ts\nconst a = **1**;\n```")).toEqual([
      { t: "code", lang: "ts", text: "const a = **1**;" },
    ]);
    expect(parseMarkdown("~~~\nDear team\n\nBody")).toEqual([
      { t: "code", lang: null, text: "Dear team\n\nBody" },
    ]);
  });

  it("nested lists, ordered starts and task items", () => {
    const [list] = parseMarkdown("1. First\n   - inner a\n   - inner b\n2. Second\n\n3. Third");
    expect(list.t).toBe("list");
    if (list.t !== "list") return;
    expect(list.ordered).toBe(true);
    expect(list.start).toBe(1);
    expect(list.items).toHaveLength(3);
    const nested = list.items[0].c[1];
    expect(nested.t).toBe("list");
    if (nested.t === "list") expect(nested.items).toHaveLength(2);

    // A model that indents a nested list by only two spaces under "1." still nests.
    const [shallow] = parseMarkdown("1. Top\n  - child\n2. Next");
    if (shallow.t !== "list") throw new Error("not a list");
    expect(shallow.items).toHaveLength(2);
    expect(shallow.items[0].c[1]?.t).toBe("list");

    const [tasks] = parseMarkdown("- [x] done\n- [ ] open\n- plain");
    if (tasks.t !== "list") throw new Error("not a list");
    expect(tasks.items.map((item) => item.checked)).toEqual([true, false, null]);
    expect(blocksText(tasks.items[0].c)).toBe("done");

    expect((parseMarkdown("3) third")[0] as { start: number | null }).start).toBe(3);
  });

  it("a horizontal rule, and a list right after a paragraph", () => {
    expect(parseMarkdown("---")).toEqual([{ t: "hr" }]);
    expect(parseMarkdown("Summary:\n- one\n- two").map((b) => b.t)).toEqual(["para", "list"]);
    // "2024." mid-paragraph is a year, not a list.
    expect(parseMarkdown("In\n2024. was busy").map((b) => b.t)).toEqual(["para"]);
  });
});

describe("chat markdown — inline", () => {
  it("bold, italic, strike and inline code", () => {
    expect(parseInline("**b** *i* _u_ ~~s~~ `c`")).toEqual([
      { t: "strong", c: [text("b")] },
      text(" "),
      { t: "em", c: [text("i")] },
      text(" "),
      { t: "em", c: [text("u")] },
      text(" "),
      { t: "del", c: [text("s")] },
      text(" "),
      { t: "code", v: "c" },
    ]);
  });

  it("leaves snake_case, lone stars and escapes alone", () => {
    expect(parseInline("snake_case_name")).toEqual([text("snake_case_name")]);
    expect(parseInline("2 * 3 * 4")).toEqual([text("2 * 3 * 4")]);
    expect(parseInline("\\*not bold\\*")).toEqual([text("*not bold*")]);
    expect(parseInline("**unclosed")).toEqual([text("**unclosed")]);
  });

  it("markup inside code stays text", () => {
    expect(parseInline("`**x** [a](javascript:alert(1))`")).toEqual([
      { t: "code", v: "**x** [a](javascript:alert(1))" },
    ]);
  });

  it("links: http(s) and mailto keep their target", () => {
    expect(parseInline("[Docs](https://example.com/a?b=1)")).toEqual([
      { t: "link", href: "https://example.com/a?b=1", c: [text("Docs")] },
    ]);
    expect(parseInline('[Mail](mailto:kim@example.com "title")')).toEqual([
      { t: "link", href: "mailto:kim@example.com", c: [text("Mail")] },
    ]);
    expect(parseInline("<https://example.com>")[0]).toEqual({
      t: "link",
      href: "https://example.com/",
      c: [text("https://example.com")],
    });
  });

  it("bare URLs link, without the sentence's trailing punctuation", () => {
    expect(parseInline("See https://example.com/x.")).toEqual([
      text("See "),
      { t: "link", href: "https://example.com/x", c: [text("https://example.com/x")] },
      text("."),
    ]);
    expect(parseInline("(https://example.com/a)")).toEqual([
      text("("),
      { t: "link", href: "https://example.com/a", c: [text("https://example.com/a")] },
      text(")"),
    ]);
  });

  it("unsafe link targets lose the link and keep the words", () => {
    for (const target of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\nscript:alert(1)",
      " javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:msgbox",
      "/relative/path",
      "//evil.example.com",
      "file:///etc/passwd",
    ]) {
      expect(safeHref(target)).toBeNull();
    }
    expect(parseInline("[click](javascript:alert(1))")).toEqual([
      { t: "link", href: null, c: [text("click")] },
    ]);
    expect(parseInline("<javascript:alert(1)>")).toEqual([text("<javascript:alert(1)>")]);
  });

  it("a link's text does not nest another link", () => {
    const [link] = parseInline("[https://a.example](https://b.example)");
    expect(link).toEqual({
      t: "link",
      href: "https://b.example/",
      c: [text("https://a.example")],
    });
  });
});

const sendAction = {
  id: "pa1",
  status: "PENDING",
  toolName: "send_email",
  toolArgs: JSON.stringify({ to: "kim@example.com", subject: "Hi", body: "Line 1\nLine 2" }),
  targetLabel: null,
  result: null,
};

const secondSend = {
  ...sendAction,
  id: "pa2",
  toolArgs: { to: "lee@example.com", subject: "Re: plan", body: "OK" },
};

describe("send-email approval cards", () => {
  it("the phase follows the row: pending, running until a result, then done", () => {
    expect(actionPhase("PENDING", null)).toBe("pending");
    expect(actionPhase("EXECUTED", null)).toBe("running");
    expect(actionPhase("EXECUTED", "Email sent")).toBe("done");
    expect(actionPhase("REJECTED", "User rejected without reason")).toBe("rejected");
    expect(actionPhase("FAILED", "Gmail refused")).toBe("failed");
  });

  it("send_email: To / Subject / Body, from a JSON string or an object", () => {
    expect(chatActionCard(sendAction)).toEqual({
      id: "pa1",
      kind: "send",
      phase: "pending",
      error: null,
      to: "kim@example.com",
      subject: "Hi",
      body: "Line 1\nLine 2",
    });
    expect(chatActionCard({ ...sendAction, toolArgs: "{not json" })).toMatchObject({
      kind: "send",
      to: null,
      subject: null,
      body: null,
    });
  });

  it("a failed action carries its error; other outcomes carry none", () => {
    expect(
      chatActionCard({ ...sendAction, status: "FAILED", result: "Quota exceeded" }),
    ).toMatchObject({ phase: "failed", error: "Quota exceeded" });
    expect(chatActionCard({ ...sendAction, status: "EXECUTED", result: "ok" })).toMatchObject({
      phase: "done",
      error: null,
    });
    expect(chatActionCard({ ...sendAction, status: "REJECTED", result: "no" })?.error).toBeNull();
  });

  it("a send that may have left is 'unknown', never 'failed'", () => {
    expect(
      chatActionCard({
        ...sendAction,
        status: "FAILED",
        result: "The message may already have been sent.",
        outcome: "UNKNOWN",
      }),
    ).toMatchObject({ phase: "unknown", error: null });
    for (const locale of [en, ko, zh]) {
      expect(locale["chat.action.sendUnknown"]).toBeTruthy();
      expect(locale["chat.action.status.unknown"]).not.toBe(locale["chat.action.status.failed"]);
    }
  });

  it("only send_email becomes a card (clean-ups are MailActionCard); order follows the message", () => {
    expect(chatActionCard({ ...sendAction, toolName: "create_event" })).toBeNull();
    expect(chatActionCard({ ...sendAction, toolName: "trash_email" })).toBeNull();
    const cards = chatActionCards(["pa2", "missing", "pa1"], [sendAction, secondSend]);
    expect(cards.map((card) => card.id)).toEqual(["pa2", "pa1"]);
    expect(cards[0]).toMatchObject({ to: "lee@example.com", subject: "Re: plan", body: "OK" });
  });

  it("polls only while an approved action has no outcome yet", () => {
    expect(actionsPollInterval(chatActionCards(["pa1"], [sendAction]))).toBe(false);
    const running = { ...sendAction, status: "EXECUTED", result: null };
    expect(actionsPollInterval(chatActionCards(["pa1"], [running]))).toBe(2_000);
    const done = { ...sendAction, status: "EXECUTED", result: "sent" };
    expect(actionsPollInterval(chatActionCards(["pa1"], [done]))).toBe(false);
  });

  it("reads pendingActionIds defensively from free-form metadata", () => {
    expect(pendingActionIdsOf({ pendingActionIds: ["a", 3, "", "b"] })).toEqual(["a", "b"]);
    expect(pendingActionIdsOf({ pendingActionIds: "a" })).toEqual([]);
    expect(pendingActionIdsOf(null)).toEqual([]);
  });
});

const user = (content: string) => ({ role: "USER", content });
const assistant = (content: string) => ({ role: "ASSISTANT", content });

describe("turn store — a turn survives navigation", () => {
  afterEach(() => resetChatSession());

  it("the chosen conversation: an id, the latest, or a new chat", () => {
    expect(resolveActiveId({ kind: "id", id: "c2" }, "c1")).toBe("c2");
    expect(resolveActiveId({ kind: "latest" }, "c1")).toBe("c1");
    expect(resolveActiveId({ kind: "new" }, "c1")).toBeNull();
  });

  it("state lives outside components: what one view set, the next one reads", () => {
    updateChatSession({ selection: { kind: "id", id: "c9" }, input: "draft" });
    updateChatSession((prev) => ({ input: `${prev.input}!` }));
    expect(getChatSession()).toMatchObject({
      selection: { kind: "id", id: "c9" },
      input: "draft!",
    });
  });

  it("polls every 2s while the server reports a turn in flight, and stops after", () => {
    expect(turnPollInterval({ turnInFlight: true })).toBe(TURN_POLL_MS);
    expect(TURN_POLL_MS).toBe(2_000);
    expect(turnPollInterval({ turnInFlight: false })).toBe(false);
    expect(turnPollInterval({})).toBe(false);
    expect(turnPollInterval(undefined)).toBe(false);
  });

  it("shows Thinking for this tab's turn or the server's, only on that thread", () => {
    const pending = { conversationId: "c1", text: "hi", baseUserCount: 1 };
    expect(isAwaitingReply(pending, "c1", false)).toBe(true);
    expect(isAwaitingReply(pending, "c2", false)).toBe(false);
    // A new chat before its conversation exists.
    expect(isAwaitingReply({ ...pending, conversationId: null }, null, undefined)).toBe(true);
    // Back after a reload: only the server knows.
    expect(isAwaitingReply(null, "c1", true)).toBe(true);
    expect(isAwaitingReply(null, "c1", undefined)).toBe(false);
  });

  it("echoes the user's words until the server's copy is in the thread", () => {
    const pending = { conversationId: "c1", text: "yes", baseUserCount: 1 };
    const before = [user("yes"), assistant("Sure?")];
    expect(pendingEcho(pending, "c1", before)).toBe("yes");
    expect(pendingEcho(pending, "c1", [...before, user("yes")])).toBeNull();
    expect(pendingEcho(pending, "c2", before)).toBeNull();
    expect(pendingEcho(null, "c1", before)).toBeNull();
    // The thread was not loaded at send time: match the last user message.
    const unknown = { conversationId: "c1", text: "hello", baseUserCount: null };
    expect(pendingEcho(unknown, "c1", [user("earlier")])).toBe("hello");
    expect(pendingEcho(unknown, "c1", [user("hello")])).toBeNull();
  });

  it("a reply that lands with no chat on screen is flagged until one opens", () => {
    expect(chatViewers()).toBe(0);
    updateChatSession({ unseenReply: true });
    const stop = markChatViewing();
    expect(chatViewers()).toBe(1);
    expect(getChatSession().unseenReply).toBe(false);
    stop();
    expect(chatViewers()).toBe(0);
  });
});

describe("chat i18n", () => {
  const keys = Object.keys(en).filter(
    (key) =>
      key.startsWith("chat.action.") ||
      key.startsWith("chat.md.") ||
      key === "chat.copy" ||
      key === "chat.copied" ||
      key === "assistantDock.openNewReply",
  );

  it("every new chat string exists in every locale", () => {
    expect(keys.length).toBeGreaterThanOrEqual(20);
    for (const table of [ko, zh] as Record<string, string>[]) {
      for (const key of keys) expect(table[key], key).toBeTruthy();
    }
  });

  it("the dropped trash card left no strings behind", () => {
    for (const table of [en, ko, zh] as Record<string, string>[]) {
      expect(Object.keys(table).filter((key) => key.startsWith("chat.action.trash."))).toEqual([]);
      expect(table["chat.action.status.trashed"]).toBeUndefined();
    }
  });
});
