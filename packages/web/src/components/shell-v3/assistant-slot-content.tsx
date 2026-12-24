"use client";

import Link from "next/link";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import { updatePanelSession } from "../../lib/assistant-panel-store";
import { useT } from "../../lib/i18n";
import { ASSISTANT_PAGE, seededComposerInput } from "../../lib/shell-v3";
import { type AssistantContext, AssistantPanel, useChatFeatures } from "../assistant";
import { Icon, Icons } from "../icons";

/**
 * What the right panel slot renders: the chat track's `AssistantPanel`
 * (components/assistant, #1961) when the user's `panelV2` chat flag is on,
 * otherwise a placeholder that links to the chat page. Mount contract
 * (#1961): the panel gets `open`, `onClose` and `context`; the shell owns the
 * open state, Ctrl/⌘+J and returning focus to the toggle (right-panel.tsx).
 *
 * A question handed over while the panel was closed (palette "Ask Klorn: …",
 * Today's ask box) becomes the composer draft — unless the user already has
 * one, which is never overwritten.
 *
 * Closed, it renders nothing; while the flags are loading it renders nothing
 * rather than flash the wrong surface.
 */
export default function AssistantSlotContent({
  open,
  onClose,
  context,
  pendingAsk,
  takeAsk,
  panelId,
}: {
  open: boolean;
  onClose: () => void;
  /** What the current screen shows, for the panel's context chip. */
  context: AssistantContext | null;
  /** A question handed over (palette "Ask Klorn: …", Today's ask box). */
  pendingAsk: string | null;
  takeAsk: () => string | null;
  panelId: string;
}) {
  const { features, loading } = useChatFeatures(open);
  const panelV2 = features.panelV2 === true;

  useEffect(() => {
    if (!open || !panelV2 || !pendingAsk) return;
    const text = takeAsk();
    if (text) seedComposer(text);
  }, [open, panelV2, pendingAsk, takeAsk]);

  if (!open || loading) return null;
  if (panelV2) {
    return (
      <div id={panelId} data-testid="assistant-panel-slot" className="flex h-full min-h-0 flex-col">
        <AssistantPanel open={open} onClose={onClose} context={context} features={features} />
      </div>
    );
  }
  return (
    <AssistantPlaceholder
      onClose={onClose}
      pendingAsk={pendingAsk}
      takeAsk={takeAsk}
      panelId={panelId}
    />
  );
}

/** Put a handed-over question in the panel's composer, keeping a typed draft. */
function seedComposer(text: string): void {
  updatePanelSession((prev) => ({ input: seededComposerInput(prev.input, text) }));
}

/** Without `panelV2`: the panel's frame, pointing at the chat page. */
function AssistantPlaceholder({
  onClose,
  pendingAsk,
  takeAsk,
  panelId,
}: {
  onClose: () => void;
  pendingAsk: string | null;
  takeAsk: () => string | null;
  panelId: string;
}) {
  const { t } = useT();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => closeRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };

  return (
    <aside
      id={panelId}
      aria-labelledby={titleId}
      data-testid="assistant-panel-placeholder"
      onKeyDown={onKeyDown}
      className="flex h-full min-h-0 flex-col bg-surface-panel"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-hairline px-3">
        <Icon icon={Icons.assistant} size={16} className="text-nav-assistant" />
        <h2 id={titleId} className="flex-1 text-role-body font-semibold text-ink">
          {t("nav.assistant")}
        </h2>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={t("shellV3.assistant.close")}
          className="focus-ring inline-flex size-9 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:size-11"
        >
          <Icon icon={Icons.close} size={16} />
        </button>
      </header>
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p className="text-role-body font-medium text-ink">
          {t("shellV3.assistant.placeholderTitle")}
        </p>
        <p className="text-role-meta text-ink-2">{t("shellV3.assistant.placeholderBody")}</p>
        {pendingAsk && (
          <p className="rounded-control border border-hairline bg-surface-app px-3 py-2 text-role-meta text-ink">
            {t("shellV3.assistant.pendingAsk", { text: pendingAsk })}
          </p>
        )}
        <Link
          href={ASSISTANT_PAGE}
          onClick={() => {
            takeAsk();
            onClose();
          }}
          className="focus-ring inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-control bg-accent-solid px-4 text-role-label font-medium text-accent-solid-ink hover:bg-accent-solid-hover"
        >
          {t("shellV3.assistant.openChat")}
          <Icon icon={Icons.forwardNav} size={16} />
        </Link>
      </div>
    </aside>
  );
}
