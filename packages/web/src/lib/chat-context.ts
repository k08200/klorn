/**
 * Context chips (chat-assistant.md §5.8): what the user is looking at — the
 * mail or thread open in the reader, a multi-selection, a calendar event,
 * today's briefing. The screen that mounts the Assistant panel passes it in;
 * the composer shows it as a chip the user can remove, and only what the
 * chips show goes to the server as `context`.
 *
 * Auto-attached context REPLACES the previous one when the screen changes
 * (the reader moved to another mail), unless the user removed it — a removed
 * chip stays removed for that same item.
 *
 * Pure and React-free so the api vitest suite can pin it.
 */

import type { ChatMessageContext } from "@klorn/contract";

/** The server's cap on `context.emailIds`. */
export const MAX_CONTEXT_EMAILS = 20;

/** What the mounting screen is showing. The Assistant panel's `context` prop. */
export type AssistantContext =
  | {
      kind: "email";
      emailId: string;
      /** The thread it belongs to, when the screen knows it. */
      threadId?: string | null;
      /** Chip text: the subject. */
      label?: string | null;
      /** The linked inbox it is in (multi-inbox), for the chip's badge. */
      account?: string | null;
    }
  | { kind: "thread"; threadId: string; label?: string | null; account?: string | null }
  | { kind: "emails"; emailIds: readonly string[]; label?: string | null }
  | { kind: "event"; eventId: string; label?: string | null }
  | { kind: "briefing"; label?: string | null };

/** One identity per item: a removed chip stays removed for exactly this item. */
export function contextKey(context: AssistantContext): string {
  switch (context.kind) {
    case "email":
      return `email:${context.emailId}`;
    case "thread":
      return `thread:${context.threadId}`;
    case "emails":
      return `emails:${[...context.emailIds].sort().join(",")}`;
    case "event":
      return `event:${context.eventId}`;
    default:
      return "briefing";
  }
}

/** The chip shown for `context`, or null when the user removed this very item. */
export function activeContext(
  context: AssistantContext | null | undefined,
  dismissedKey: string | null,
): AssistantContext | null {
  if (!context) return null;
  if (context.kind === "emails" && context.emailIds.length === 0) return null;
  return contextKey(context) === dismissedKey ? null : context;
}

/** The request's `context` for the chip on screen; null sends none. */
export function contextBody(context: AssistantContext | null): ChatMessageContext | null {
  if (!context) return null;
  switch (context.kind) {
    case "email":
      return {
        emailId: context.emailId,
        ...(context.threadId ? { threadId: context.threadId } : {}),
      };
    case "thread":
      return { threadId: context.threadId };
    case "emails": {
      const ids = [...new Set(context.emailIds)].slice(0, MAX_CONTEXT_EMAILS);
      return ids.length === 1 ? { emailId: ids[0] } : { emailIds: ids };
    }
    case "event":
      return { eventId: context.eventId };
    default:
      return { briefing: true };
  }
}

/** The locale key naming the chip's kind (its label carries the specifics). */
export function contextKindKey(context: AssistantContext): string {
  return `chat.context.${context.kind}`;
}
