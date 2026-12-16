/**
 * Chats — the Assistant's conversation history (chat-assistant.md §5.7, the
 * label is "Chats" so it never clashes with Activity's History view).
 *
 * The server titles a conversation from its first question (first 60
 * characters, no model call — founder decision 2026-12-15); `autoTitle` is
 * the same rule so a brand-new chat shows its title before the list
 * refreshes. Delete is immediate and permanent (no trash, no undo).
 *
 * Pure and React-free so the api vitest suite can pin it.
 */

import type { ChatConversationSummary } from "@klorn/contract";

export const AUTO_TITLE_MAX_CHARS = 60;
/** The server's rename bounds (PATCH /conversations/:id). */
export const TITLE_MAX_CHARS = 120;

/** Mirrors packages/api/src/agentcore/chat-title.ts: code points, whitespace collapsed. */
export function autoTitle(firstQuestion: string): string {
  const flat = firstQuestion.replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, AUTO_TITLE_MAX_CHARS).join("").trimEnd();
}

/** A rename as the server will accept it, or null when it is not a valid title. */
export function cleanTitle(raw: string): string | null {
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title || Array.from(title).length > TITLE_MAX_CHARS) return null;
  return title;
}

export type ChatGroup = "pinned" | "today" | "week" | "older";

export const CHAT_GROUPS: readonly ChatGroup[] = ["pinned", "today", "week", "older"];

const DAY_MS = 86_400_000;

/** Which section a conversation lists under, relative to `now` (local calendar day). */
export function chatGroupOf(conversation: ChatConversationSummary, now: Date): ChatGroup {
  if (conversation.pinned) return "pinned";
  const updated = new Date(conversation.updatedAt);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (updated.getTime() >= startOfToday) return "today";
  if (updated.getTime() >= startOfToday - 6 * DAY_MS) return "week";
  return "older";
}

/** Sections in display order, empty ones dropped; the server's order kept within each. */
export function groupChats(
  conversations: readonly ChatConversationSummary[],
  now: Date,
): { group: ChatGroup; items: ChatConversationSummary[] }[] {
  const buckets = new Map<ChatGroup, ChatConversationSummary[]>();
  for (const conversation of conversations) {
    const group = chatGroupOf(conversation, now);
    const list = buckets.get(group) ?? [];
    list.push(conversation);
    buckets.set(group, list);
  }
  return CHAT_GROUPS.flatMap((group) => {
    const items = buckets.get(group);
    return items?.length ? [{ group, items }] : [];
  });
}

/** Pages of GET /conversations into one list, a conversation listed once. */
export function mergePages(
  pages: readonly { conversations: ChatConversationSummary[] }[],
): ChatConversationSummary[] {
  const seen = new Set<string>();
  const out: ChatConversationSummary[] = [];
  for (const page of pages) {
    for (const conversation of page.conversations) {
      if (seen.has(conversation.id)) continue;
      seen.add(conversation.id);
      out.push(conversation);
    }
  }
  return out;
}

/** The conversation list's query string. */
export function conversationsPath(q: string, cursor: string | null): string {
  const params = new URLSearchParams();
  const query = q.trim();
  if (query) params.set("q", query);
  if (cursor) params.set("cursor", cursor);
  const search = params.toString();
  return `/api/chat/conversations${search ? `?${search}` : ""}`;
}
