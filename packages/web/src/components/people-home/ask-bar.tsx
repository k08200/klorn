"use client";

import { askAssistant } from "../../lib/assistant-ask";
import type { AssistantContext } from "../../lib/chat-context";
import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";

/**
 * The sheet's last line: ask about what is open. It hands the words to the
 * Assistant panel's composer; nothing is sent until the user sends it there.
 */
export function AskBar({
  context,
  label,
  chips,
}: {
  /** The open mail or conversation: it goes along, so the answer is about it. */
  context: AssistantContext | null;
  label: string;
  chips: readonly string[];
}) {
  const { t } = useT();
  return (
    <div className="ph-ask">
      <button
        type="button"
        className="ph-ask-main focus-ring"
        onClick={() => askAssistant("", context)}
      >
        <Icon icon={Icons.assistant} size={20} className="text-nav-assistant" />
        <span>{label}</span>
        <span className="sr-only">{t("shellV3.assistant.toggle")}</span>
      </button>
      <span className="ph-ask-chips">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => askAssistant(chip, context)}
            className="ph-ask-chip focus-ring"
          >
            {chip}
          </button>
        ))}
      </span>
    </div>
  );
}
