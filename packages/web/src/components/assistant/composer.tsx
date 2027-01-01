"use client";

/**
 * The Assistant composer (chat-assistant.md §5.2): the context chip row, a
 * multi-line textarea that grows to 40% of the panel, and Send — which turns
 * into Stop while this conversation's turn runs.
 *
 * Enter sends, Shift+Enter breaks the line, Enter that ends an IME
 * composition does nothing. Escape stops a running turn (no confirmation:
 * only what has not run yet is skipped), otherwise it asks the panel to close.
 */

import { type RefObject, useId } from "react";
import { type AssistantContext, contextKindKey } from "../../lib/chat-context";
import { useT } from "../../lib/i18n";
import { useAutosizeTextarea } from "../../lib/use-autosize-textarea";
import { AiModelLine } from "../ai-model-line";
import { Icon, Icons } from "../icons";
import Button from "../ui/button";
import VoiceButton from "../voice-button";

export const COMPOSER_MAX_LENGTH = 4000;

export function ContextChip({
  context,
  onRemove,
}: {
  context: AssistantContext;
  onRemove: () => void;
}) {
  const { t } = useT();
  const kind = t(contextKindKey(context));
  const label =
    context.label?.trim() ||
    (context.kind === "emails"
      ? t("chat.context.emailsCount", { count: String(context.emailIds.length) })
      : kind);
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-chip border border-hairline bg-surface-panel pl-2 text-role-caption text-ink-2">
      <span className="shrink-0 font-medium text-ink-3">{kind}</span>
      <span className="truncate text-ink">{label}</span>
      {"account" in context && context.account && (
        <span className="shrink-0 text-ink-3">· {context.account}</span>
      )}
      <Button
        variant="chip"
        size="icon"
        aria-label={t("chat.context.remove", { label })}
        onClick={onRemove}
        className="bg-transparent"
      >
        <Icon icon={Icons.close} size={16} />
      </Button>
    </span>
  );
}

export function Composer({
  inputRef,
  value,
  onChange,
  onSend,
  onStop,
  onEscape,
  running,
  canStop,
  stopping,
  context,
  onRemoveContext,
  failed,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (update: string | ((prev: string) => string)) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onEscape: () => void;
  /** This conversation's turn is running. */
  running: boolean;
  canStop: boolean;
  stopping: boolean;
  context: AssistantContext | null;
  onRemoveContext: () => void;
  failed: boolean;
}) {
  const { t } = useT();
  const errorId = useId();
  useAutosizeTextarea(inputRef, value);

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!running) onSend(value);
      }}
    >
      {failed && (
        <p id={errorId} role="alert" className="text-role-label text-state-danger-ink">
          {t("chat.sendFailed")}
        </p>
      )}
      <div className="rounded-card border border-hairline-control bg-surface-panel px-3 pt-2 pb-1.5 focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-focus">
        {context && (
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            <ContextChip context={context} onRemove={onRemoveContext} />
          </div>
        )}
        <textarea
          ref={inputRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!running) onSend(value);
              return;
            }
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (running && canStop) onStop();
              else onEscape();
            }
          }}
          rows={2}
          maxLength={COMPOSER_MAX_LENGTH}
          placeholder={t("chat.inputPlaceholder")}
          aria-label={t("chat.panel.composerLabel")}
          aria-describedby={failed ? errorId : undefined}
          className="block min-h-14 w-full resize-none bg-transparent text-role-body text-ink outline-none placeholder:text-ink-3 pointer-coarse:text-field max-rail:text-field"
        />
        <div className="mt-1 flex items-center justify-between gap-2">
          <VoiceButton
            onTranscript={(text) =>
              onChange((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
            }
          />
          {running && canStop ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={stopping}
              disabled={stopping}
              onClick={onStop}
              icon={<span aria-hidden="true" className="size-2.5 shrink-0 bg-current" />}
            >
              {t("chat.panel.stop")}
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!value.trim() || running}
              icon={<Icon icon={Icons.send} size={16} />}
            >
              {t("chat.send")}
            </Button>
          )}
        </div>
      </div>
      <AiModelLine kind="chat" />
    </form>
  );
}
