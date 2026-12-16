"use client";

/**
 * Sources (chat-assistant.md §5.3): inline citation chips in the answer, a
 * preview on hover (150 ms) or focus, and the Sources row under the answer —
 * up to three chips plus "+N", which expands to the full list. A source opens
 * the mail in Mail's reader; the panel stays where it is.
 */

import type { ChatSource } from "@klorn/contract";
import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type SourceEntry, senderName, sourceHref, sourceRow } from "../../lib/chat-citations";
import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";

const PREVIEW_DELAY_MS = 150;

/** What opening a source does; the mounting screen may open it in place. */
export type OpenSource = (source: ChatSource) => void;

function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function SourceLink({
  source,
  onOpen,
  className,
  children,
  ariaLabel,
  describedBy,
  onFocus,
  onBlur,
}: {
  source: ChatSource;
  onOpen?: OpenSource;
  className: string;
  children: ReactNode;
  ariaLabel?: string;
  describedBy?: string;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(source);
  };
  return (
    <a
      href={sourceHref(source)}
      onClick={click}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      onFocus={onFocus}
      onBlur={onBlur}
      className={className}
    >
      {children}
    </a>
  );
}

/** `[1]` in the answer: a focusable chip with a preview. */
export function CitationChip({
  n,
  source,
  onOpen,
}: {
  n: number;
  source: ChatSource;
  onOpen?: OpenSource;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const previewId = useId();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };
  const name = senderName(source.from);
  const date = shortDate(source.date);

  return (
    <span
      className="relative whitespace-nowrap"
      onMouseEnter={() => show(PREVIEW_DELAY_MS)}
      onMouseLeave={hide}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {"⁠"}
      <SourceLink
        source={source}
        onOpen={onOpen}
        ariaLabel={t("chat.source.citeLabel", {
          n: String(n),
          from: name,
          date,
          subject: source.subject,
        })}
        describedBy={open ? previewId : undefined}
        onFocus={() => show(0)}
        onBlur={hide}
        // 16px visible, 24×24 hit area through padding (WCAG 2.5.8).
        className="focus-ring mx-0.5 inline-flex min-h-6 min-w-6 items-center justify-center align-super"
      >
        <span
          aria-hidden="true"
          className="inline-flex h-4 min-w-4 items-center justify-center rounded-chip bg-accent-solid/12 px-1 text-role-caption leading-none font-semibold text-accent-deep"
        >
          {n}
        </span>
      </SourceLink>
      {open && (
        <span
          id={previewId}
          role="tooltip"
          className="absolute bottom-full left-0 z-30 mb-1 block w-64 whitespace-normal rounded-card border border-hairline bg-surface-elevated p-3 text-left shadow-menu"
        >
          <span className="block truncate text-role-label font-semibold text-ink">{name}</span>
          <span className="block text-role-caption text-ink-3">
            {date}
            {source.account ? ` · ${source.account}` : ""}
          </span>
          <span className="mt-1 line-clamp-2 block text-role-label text-ink-2">
            {source.subject || t("chat.source.noSubject")}
          </span>
        </span>
      )}
    </span>
  );
}

function SourceChip({ entry, onOpen }: { entry: SourceEntry; onOpen?: OpenSource }) {
  const { t } = useT();
  const name = senderName(entry.source.from);
  return (
    <SourceLink
      source={entry.source}
      onOpen={onOpen}
      ariaLabel={t("chat.source.chipLabel", {
        from: name,
        subject: entry.source.subject || t("chat.source.noSubject"),
      })}
      className="focus-ring inline-flex min-h-8 max-w-60 items-center gap-1.5 rounded-chip border border-hairline bg-surface-panel px-2 text-role-caption text-ink-2 hover:bg-hover pointer-coarse:min-h-11"
    >
      {entry.n !== null && (
        <span aria-hidden="true" className="font-semibold text-accent-deep">
          {entry.n}
        </span>
      )}
      <span className="truncate">
        {name} · {entry.source.subject || t("chat.source.noSubject")}
      </span>
    </SourceLink>
  );
}

/** The row under an answer: three chips, "+N", and the full list on demand. */
export function SourcesRow({
  entries,
  onOpen,
}: {
  entries: readonly SourceEntry[];
  onOpen?: OpenSource;
}) {
  const { t } = useT();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  if (entries.length === 0) return null;
  const { chips, more } = sourceRow(entries);

  return (
    <section aria-label={t("chat.source.title")} className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-role-caption font-medium text-ink-3">{t("chat.source.title")}</span>
        {!expanded &&
          chips.map((entry) => <SourceChip key={entry.source.ref} entry={entry} onOpen={onOpen} />)}
        {(more > 0 || expanded) && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((v) => !v)}
            className="focus-ring inline-flex min-h-8 items-center gap-1 rounded-chip px-2 text-role-caption font-medium text-ink-2 hover:bg-hover pointer-coarse:min-h-11"
          >
            {expanded ? t("chat.source.less") : t("chat.source.more", { count: String(more) })}
            <Icon icon={Icons.expand} size={16} className={expanded ? "rotate-180" : ""} />
          </button>
        )}
      </div>
      {expanded && (
        <ol id={listId} className="divide-y divide-hairline rounded-card border border-hairline">
          {entries.map((entry) => (
            <li key={entry.source.ref}>
              <SourceLink
                source={entry.source}
                onOpen={onOpen}
                className="focus-ring flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-hover"
              >
                <span className="w-5 shrink-0 text-role-caption font-semibold text-accent-deep">
                  {entry.n ?? ""}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-role-label font-semibold text-ink">
                      {senderName(entry.source.from)}
                    </span>
                    <span className="shrink-0 text-role-caption text-ink-3">
                      {shortDate(entry.source.date)}
                    </span>
                  </span>
                  <span className="block truncate text-role-label text-ink-2">
                    {entry.source.subject || t("chat.source.noSubject")}
                  </span>
                  {entry.source.account && (
                    <span className="block truncate text-role-caption text-ink-3">
                      {entry.source.account}
                    </span>
                  )}
                </span>
              </SourceLink>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
