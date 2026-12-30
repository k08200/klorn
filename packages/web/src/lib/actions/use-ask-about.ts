"use client";

/**
 * "Ask about this" for a client surface (chat-assistant.md §12 B4): returns a
 * function that puts a context chip on the Assistant panel and opens it, or
 * null where the panel cannot take one — no SHELL_V3 right panel (legacy
 * shell: the dock has no context) or the chat track's CHAT_PANEL_V2 is off.
 * A null hides every "Ask about this" entry, so nothing offers what would not
 * work.
 */

import { useCallback } from "react";
import { useRightPanel } from "../../components/shell-v3/right-panel";
import type { AssistantContext } from "../chat-context";
import { useChatFeatures } from "../chat-features";

export function useAskAbout(): ((context: AssistantContext | null) => void) | null {
  const panel = useRightPanel();
  const { features } = useChatFeatures(panel !== null);
  const setContext = panel?.setContext;
  const openPanel = panel?.openPanel;
  const ask = useCallback(
    (context: AssistantContext | null) => {
      if (!context || !setContext || !openPanel) return;
      setContext(context);
      openPanel(undefined, context);
    },
    [setContext, openPanel],
  );
  return panel && features.panelV2 === true ? ask : null;
}
