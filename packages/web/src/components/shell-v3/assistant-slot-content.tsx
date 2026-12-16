"use client";

import Link from "next/link";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import { useT } from "../../lib/i18n";
import { ASSISTANT_PAGE } from "../../lib/shell-v3";
import { Icon, Icons } from "../icons";

/**
 * What the right panel slot renders. Until the chat track's `AssistantPanel`
 * (components/assistant, w2-web-chat) is on main this is a placeholder with
 * the same mount contract — `open`, `onClose` — so the swap is this one file:
 *
 *   const { features } = useChatFeatures();
 *   return features.panelV2
 *     ? <AssistantPanel open={open} onClose={onClose} context={context} />
 *     : <placeholder below>;
 *
 * Closed, it renders nothing. It is the complementary landmark (an <aside>
 * named "Assistant"), takes focus when it opens and closes on Esc.
 */
export default function AssistantSlotContent({
  open,
  onClose,
  pendingAsk,
  takeAsk,
  panelId,
}: {
  open: boolean;
  onClose: () => void;
  /** A question handed over (palette "Ask Klorn: …", Today's ask box). */
  pendingAsk: string | null;
  takeAsk: () => string | null;
  panelId: string;
}) {
  const { t } = useT();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => closeRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  if (!open) return null;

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
        <Icon icon={Icons.assistant} size={16} className="text-accent-deep" />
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
