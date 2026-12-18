/**
 * Hub chat sessions (calendar & chat accuracy plan, S5 / R14) — the pure
 * rules in packages/web/src/lib/chat-turn-store.ts behind the Chats list on
 * /assistant/chat: which chats show the running dot (and so cannot be
 * deleted), and where the thread goes when a chat is deleted.
 * Run from the api suite because the web package has no unit-test runner.
 */

import { describe, expect, it } from "vitest";
import {
  type ChatSelection,
  type PendingTurn,
  resolveActiveId,
  runningConversationIds,
  selectionAfterDelete,
} from "../../../web/src/lib/chat-turn-store";

const pending = (conversationId: string | null): PendingTurn => ({
  conversationId,
  text: "hi",
  baseUserCount: 0,
});

describe("runningConversationIds", () => {
  it("is empty with no turn anywhere", () => {
    expect(runningConversationIds(null, "c-1", false)).toEqual([]);
    expect(runningConversationIds(null, null, undefined)).toEqual([]);
  });

  it("lists this tab's turn, even in a chat not on screen", () => {
    expect(runningConversationIds(pending("c-2"), "c-1", false)).toEqual(["c-2"]);
  });

  it("skips a turn still creating its conversation (no id yet)", () => {
    expect(runningConversationIds(pending(null), null, undefined)).toEqual([]);
  });

  it("lists the chat on screen while the server reports a turn (another tab, a reload)", () => {
    expect(runningConversationIds(null, "c-1", true)).toEqual(["c-1"]);
  });

  it("lists a chat once when both say so", () => {
    expect(runningConversationIds(pending("c-1"), "c-1", true)).toEqual(["c-1"]);
  });
});

describe("selectionAfterDelete", () => {
  const picked: ChatSelection = { kind: "id", id: "c-3" };

  it("leaves a deleted chat that was on screen for a new chat", () => {
    expect(selectionAfterDelete(picked, "c-3", "c-3")).toEqual({ kind: "new" });
  });

  it("also when the chat on screen was the latest, not a pick", () => {
    const latest: ChatSelection = { kind: "latest" };
    expect(selectionAfterDelete(latest, "c-1", "c-1")).toEqual({ kind: "new" });
  });

  it("keeps the selection when another chat was deleted", () => {
    expect(selectionAfterDelete(picked, "c-3", "c-7")).toBe(picked);
    const latest: ChatSelection = { kind: "latest" };
    expect(selectionAfterDelete(latest, "c-1", "c-7")).toBe(latest);
  });

  it("a pick from the list is what the thread shows", () => {
    expect(resolveActiveId({ kind: "id", id: "c-5" }, "c-1")).toBe("c-5");
  });
});
