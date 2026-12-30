/**
 * The answers a reply draft can be asked for, as the intent of the draft
 * (routes/email-replies.ts: /reply-options and /suggested-replies).
 */

import type { ReplyOptionTone } from "@klorn/contract";

// Fixed tone presets for /reply-options. The order is wire contract: clients
// (desktop PushCard) bind keys 1/2/3 positionally, so accept/decline/info must
// never be reordered. The "Accept"/"decline" wording also steers the draft LLM
// via the existing intent channel — no new prompt surface.
export const REPLY_OPTION_PRESETS: ReadonlyArray<{ tone: ReplyOptionTone; intent: string }> = [
  {
    tone: "accept",
    intent: "Accept or agree to the sender's request. Keep it short and positive.",
  },
  {
    tone: "decline",
    intent: "Politely decline or defer the sender's request without over-apologizing.",
  },
  {
    tone: "info",
    intent:
      "Ask one concise clarifying question or request the missing information needed to proceed.",
  },
];

// Suggested replies (MAIL_V3, mail.md §12 A8): three one-line answers the
// reader shows as chips that fill the composer. Same draft generation as
// /reply-options (the intent channel steers it); the order is fixed so a
// client can bind keys positionally.
export const SUGGESTED_REPLY_PRESETS: ReadonlyArray<{ tone: ReplyOptionTone; intent: string }> = [
  {
    tone: "accept",
    intent:
      "Write ONE short sentence (at most 15 words) that accepts or agrees. No greeting, no sign-off.",
  },
  {
    tone: "decline",
    intent:
      "Write ONE short sentence (at most 15 words) that politely declines or defers. No greeting, no sign-off.",
  },
  {
    tone: "info",
    intent:
      "Write ONE short sentence (at most 15 words) that asks the single most useful clarifying question. No greeting, no sign-off.",
  },
];

/** Longest suggested reply kept (a chip, not a draft). */
export const SUGGESTED_REPLY_MAX_CHARS = 160;

/** "Hi Nadia," alone on a line: a greeting, not an answer. */
const GREETING_ONLY = /^.{1,40}[,，:：]$/u;

/** A draft cut down to a chip: its first line that is not a bare greeting, clipped. */
export function toSuggestedReply(draft: string): string {
  const lines = draft
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const line = lines.find((l) => !GREETING_ONLY.test(l)) ?? lines[0] ?? "";
  return line.length > SUGGESTED_REPLY_MAX_CHARS
    ? `${line.slice(0, SUGGESTED_REPLY_MAX_CHARS - 1).trimEnd()}…`
    : line;
}
