"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ASSISTANT_ASK_EVENT,
  ASSISTANT_OPEN_EVENT,
  type AssistantAskDetail,
} from "../../lib/assistant-ask";
import type { AssistantContext } from "../../lib/chat-context";
import { handToChat } from "../../lib/chat-turn-store";
import { useT } from "../../lib/i18n";
import { ASSISTANT_PAGE, ASSISTANT_PANEL, PANEL_PUSH_QUERY, PHONE_QUERY } from "../../lib/shell-v3";
import { useHotkeys } from "../../lib/use-hotkeys";
import { useMediaQuery } from "../../lib/use-media-query";
import { SplitPane } from "../ui/split-pane";
import AssistantSlotContent from "./assistant-slot-content";

/**
 * The app shell's right panel (shell-ia.md §5.1, S1 `RightPanelSlot`): the
 * Assistant, opened from anywhere with Ctrl/⌘+J (`assistant.toggle` in
 * lib/hotkeys.ts), the toolbar button, the palette's "Ask Klorn: …", or the
 * existing `askAssistant()` / `openAssistant()` events.
 *
 * - From 1200px it pushes: a SplitPane beside <main>, resizable and
 *   remembered (`klorn.split.assistant`).
 * - From 600px it is an overlay sheet on the right edge.
 * - Below 600px there is no side: the toggle opens the chat route.
 *
 * What renders INSIDE is `AssistantSlotContent`: the chat track's
 * `AssistantPanel` (mount contract: `open`, `onClose`, `context`). The shell
 * owns the open state, Ctrl/⌘+J and the focus return — focus goes back to
 * whatever opened the panel when it closes.
 */

export interface RightPanelState {
  open: boolean;
  /** A question waiting for the composer (palette "Ask Klorn: …", Today's ask box). */
  pendingAsk: string | null;
  toggle: () => void;
  /** `about` goes along on a phone, where this screen and its context are left. */
  openPanel: (ask?: string, about?: AssistantContext | null) => void;
  close: () => void;
  /** The pending question was taken by the panel. */
  takeAsk: () => string | null;
  /** id of the panel's landmark, for aria-controls on the toggles. */
  panelId: string;
  /** What the current screen shows, passed to the panel as its `context`. */
  context: AssistantContext | null;
  /** A screen announces what it shows (null when it unmounts). */
  setContext: (context: AssistantContext | null) => void;
}

const RightPanelContext = createContext<RightPanelState | null>(null);

export function useRightPanel(): RightPanelState | null {
  return useContext(RightPanelContext);
}

/** True while the open Assistant takes its width from the page (not laid over it). */
export function useAssistantBeside(): boolean {
  const panel = useRightPanel();
  const push = useMediaQuery(PANEL_PUSH_QUERY);
  return push && panel?.open === true;
}

export function RightPanelProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);
  const [pendingAsk, setPendingAsk] = useState<string | null>(null);
  const [context, setContext] = useState<AssistantContext | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const panelId = useId();

  const openPanel = useCallback(
    (ask?: string, about?: AssistantContext | null) => {
      // The phone has no side to open on: the Assistant is its own screen.
      if (phone) {
        handToChat(ask ?? "", about);
        router.push(ASSISTANT_PAGE);
        return;
      }
      if (ask) setPendingAsk(ask);
      const active = document.activeElement;
      returnFocusRef.current = active instanceof HTMLElement ? active : null;
      setOpen(true);
    },
    [phone, router],
  );

  const close = useCallback(() => {
    setOpen(false);
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target?.isConnected) window.requestAnimationFrame(() => target.focus());
  }, []);

  const toggle = useCallback(() => {
    if (open) close();
    else openPanel();
  }, [open, close, openPanel]);

  const takeAsk = useCallback(() => {
    const text = pendingAsk;
    setPendingAsk(null);
    return text;
  }, [pendingAsk]);

  // Ctrl/⌘+J: the shell owns `assistant.toggle` while SHELL_V3 is on
  // (keyboard-shortcuts.tsx steps aside).
  useHotkeys("global", { "assistant.toggle": { run: toggle } }, true);

  // The dock's events keep working: Today's ask box and the reader's button
  // open the panel instead of the floating dock.
  useEffect(() => {
    const onAsk = (event: Event) => {
      const { text, context: about } = (event as CustomEvent<AssistantAskDetail>).detail ?? {};
      openPanel(typeof text === "string" ? text : undefined, about);
    };
    const onOpen = () => openPanel();
    window.addEventListener(ASSISTANT_ASK_EVENT, onAsk);
    window.addEventListener(ASSISTANT_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(ASSISTANT_ASK_EVENT, onAsk);
      window.removeEventListener(ASSISTANT_OPEN_EVENT, onOpen);
    };
  }, [openPanel]);

  // Shrinking to a phone closes the side panel (the route takes over).
  useEffect(() => {
    if (phone) setOpen(false);
  }, [phone]);

  const value = useMemo(
    () => ({ open, pendingAsk, toggle, openPanel, close, takeAsk, panelId, context, setContext }),
    [open, pendingAsk, toggle, openPanel, close, takeAsk, panelId, context],
  );
  return <RightPanelContext.Provider value={value}>{children}</RightPanelContext.Provider>;
}

/**
 * The slot itself: wraps the page column. Closed, it is just the column.
 * Open, it pushes from 1200px and overlays from 600px.
 */
export function RightPanelSlot({ children }: { children: ReactNode }) {
  const panel = useRightPanel();
  const { t } = useT();
  const push = useMediaQuery(PANEL_PUSH_QUERY);
  // A route change keeps the panel (and its conversation) open: it is a
  // tool, not a page.
  const open = panel?.open === true;

  if (!panel) return <>{children}</>;

  const content = (
    <AssistantSlotContent
      open={open}
      onClose={panel.close}
      context={panel.context}
      pendingAsk={panel.pendingAsk}
      takeAsk={panel.takeAsk}
      panelId={panel.panelId}
    />
  );

  // The page sits at one place in the tree, open or closed, beside or under
  // the panel: opening the Assistant never mounts it again (a reply being
  // written stays).
  const beside = open && push;
  return (
    <>
      <SplitPane
        storageKey={ASSISTANT_PANEL.storageKey}
        anchor="end"
        defaultSize={ASSISTANT_PANEL.defaultSize}
        min={ASSISTANT_PANEL.min}
        max={ASSISTANT_PANEL.max}
        keepRoom={ASSISTANT_PANEL.pageRoomRem}
        fold={beside ? undefined : "end"}
        label={t("shellV3.assistant.resize")}
        className="h-full flex-1"
        start={<div className="flex h-full min-w-0 flex-col">{children}</div>}
        end={beside ? content : null}
      />
      {open && !push && (
        <div
          data-testid="assistant-overlay"
          className="panel-elevated fixed inset-y-0 right-0 z-[70] flex w-[min(400px,calc(100vw-72px))] flex-col border-l border-hairline bg-surface-panel pt-safe pb-safe pr-safe motion-safe:transition-transform motion-safe:duration-200 starting:motion-safe:translate-x-4"
        >
          {content}
        </div>
      )}
    </>
  );
}
