"use client";

/**
 * The mail D-n chip and the reader's deadline line (DUE_HORIZON, deadline plan
 * stage SD). Words come from due-chip-model.ts; this file only draws them.
 *
 * - The chip is text in a tinted capsule: overdue in danger, today / D-1 in
 *   warn, the rest neutral. The words say it all, so colour is never the only
 *   cue; its accessible name reads "Deadline: …" with the full date.
 * - The reader line states the deadline in full and where it came from, then
 *   the mail's own words as a quote: plain text, attributed to the mail.
 */

import type { DueChip, DueLine } from "./due-chip-model";

const TONE_CLASS: Record<DueChip["tone"], string> = {
  danger: "bg-state-danger-bg text-state-danger-ink",
  warn: "bg-state-warn-bg text-state-warn-ink",
  neutral: "bg-hover text-ink-2",
};

export function DueChipView({ chip }: { chip: DueChip }) {
  return (
    <span
      data-testid="due-chip"
      data-tone={chip.tone}
      role="img"
      aria-label={chip.aria}
      title={chip.aria}
      className={`shrink-0 whitespace-nowrap rounded-chip px-1.5 text-role-caption font-semibold tabular-nums forced-colors:border forced-colors:border-[CanvasText] ${TONE_CLASS[chip.tone]}`}
    >
      {chip.label}
    </span>
  );
}

export function ReaderDueLine({
  line,
  title,
  quoteLabel,
}: {
  line: DueLine;
  /** "Deadline" */
  title: string;
  /** "In the mail" */
  quoteLabel: string;
}) {
  return (
    <section
      data-testid="reader-due"
      aria-label={title}
      className="flex flex-col gap-1 rounded-control border border-hairline px-3 py-2"
    >
      <p className="flex flex-wrap items-center gap-2 text-role-label text-ink">
        <span className="font-semibold">{title}</span>
        <time dateTime={line.iso}>{line.when}</time>
        <DueChipView chip={line.chip} />
        {line.source && <span className="text-role-caption text-ink-3">· {line.source}</span>}
      </p>
      {line.evidence && (
        <figure className="m-0 flex min-w-0 gap-1.5 text-role-caption">
          <figcaption className="shrink-0 text-ink-3">{quoteLabel}</figcaption>
          <blockquote className="m-0 min-w-0 truncate text-ink-2" title={line.evidence}>
            “{line.evidence}”
          </blockquote>
        </figure>
      )}
    </section>
  );
}
