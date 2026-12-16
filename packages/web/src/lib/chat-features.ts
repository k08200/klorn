"use client";

/**
 * The chat redesign flags open to this user (GET /api/chat/features). An API
 * without the route (404) or a failed read leaves every flag off, so the
 * legacy chat keeps rendering.
 */

import type { ChatFeaturesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";

export const CHAT_FEATURES_OFF: ChatFeaturesResponse = {
  panelV2: false,
  steps: false,
  sources: false,
  draftEdit: false,
};

export const chatFeaturesKey = ["chat", "features"] as const;

/** Strict booleans from whatever the server answered. */
export function readChatFeatures(raw: unknown): ChatFeaturesResponse {
  if (!raw || typeof raw !== "object") return CHAT_FEATURES_OFF;
  const r = raw as Record<string, unknown>;
  return {
    panelV2: r.panelV2 === true,
    steps: r.steps === true,
    sources: r.sources === true,
    draftEdit: r.draftEdit === true,
  };
}

export function useChatFeatures(enabled = true): {
  features: ChatFeaturesResponse;
  /** Still deciding: render nothing rather than flash the wrong surface. */
  loading: boolean;
} {
  const query = useQuery({
    queryKey: chatFeaturesKey,
    queryFn: async () => {
      try {
        return readChatFeatures(await apiFetch<unknown>("/api/chat/features"));
      } catch {
        return CHAT_FEATURES_OFF;
      }
    },
    enabled,
    staleTime: 5 * 60_000,
  });
  return { features: query.data ?? CHAT_FEATURES_OFF, loading: enabled && query.isLoading };
}
