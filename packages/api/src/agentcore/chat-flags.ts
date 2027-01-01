/**
 * Flags of the chat assistant redesign (docs/design/redesign-2026-12/
 * chat-assistant.md §12 Phase A). Each is OFF by default, takes the rollout
 * cohort (`cohort` + ROLLOUT_COHORT_USER_IDS), and is read per call — flipping
 * one is a deploy-free env change.
 *
 * - CHAT_STEPS_ENABLED: the turn event stream (SSE on POST …/messages, replay
 *   on GET …/turn/events), `metadata.steps`, and POST …/turn/cancel.
 * - CHAT_SOURCES_ENABLED: `S1…` refs on mail tool results, the `[S1]` citation
 *   prompt, and `metadata.sources`.
 * - CHAT_DRAFT_EDIT_ENABLED: PATCH /api/chat/pending-actions/:id.
 * - CHAT_PANEL_V2: conversation rename / pin / delete (the read-only list
 *   search and paging are additive and unflagged).
 * - CHAT_TURN_CACHE_ENABLED: rounds after the first mark the tool results read
 *   so far for Anthropic's 5-minute prompt cache, so the next round does not
 *   pay full price for them again. Puts mail text in that cache.
 * - CHAT_FINDER_ENABLED: the cheapest model finds the mails and events of a
 *   question, and the person's model reads them in full and answers
 *   (chat-finder.ts).
 * - CHAT_AUTO_MODEL_ENABLED: who has picked no model gets the one that fits the
 *   question. Works with the flag above only, which decides it on the way.
 */

import { featureOpenTo } from "../config.js";

export const CHAT_STEPS_FLAGS = ["CHAT_STEPS_ENABLED"] as const;
export const CHAT_SOURCES_FLAGS = ["CHAT_SOURCES_ENABLED"] as const;
export const CHAT_DRAFT_EDIT_FLAGS = ["CHAT_DRAFT_EDIT_ENABLED"] as const;
export const CHAT_PANEL_V2_FLAGS = ["CHAT_PANEL_V2"] as const;

export const CHAT_TURN_CACHE_FLAGS = ["CHAT_TURN_CACHE_ENABLED"] as const;

export const CHAT_FINDER_FLAGS = ["CHAT_FINDER_ENABLED"] as const;
export const CHAT_AUTO_MODEL_FLAGS = [...CHAT_FINDER_FLAGS, "CHAT_AUTO_MODEL_ENABLED"] as const;

export function chatFinderOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_FINDER_FLAGS);
}

export function chatAutoModelOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_AUTO_MODEL_FLAGS);
}

export function chatTurnCacheOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_TURN_CACHE_FLAGS);
}

export function chatStepsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_STEPS_FLAGS);
}

export function chatSourcesOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_SOURCES_FLAGS);
}

export function chatDraftEditOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_DRAFT_EDIT_FLAGS);
}

export function chatPanelV2OpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_PANEL_V2_FLAGS);
}
