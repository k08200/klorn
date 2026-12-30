"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { letterParagraphs, markRuns } from "../../lib/people-home";
import { Icon, Icons } from "../icons";
import { Face } from "./face";

/** Who wrote it, from which address, when. */
export function LetterHead({
  name,
  emailId,
  note,
  time,
  tag,
}: {
  name: string;
  emailId?: string;
  note: string;
  time: string | null;
  tag?: ReactNode;
}) {
  return (
    <div className="ph-letter-head">
      <Face name={name} emailId={emailId} />
      <div className="min-w-0 flex-1">
        <p className="ph-letter-name">
          <b className="truncate">{name}</b>
          {tag}
        </p>
        <p className="ph-letter-note">{note}</p>
      </div>
      {time && <time className="ph-letter-time">{time}</time>}
    </div>
  );
}

/** The mail's own words, with the sentences that carry the ask underlined. */
export function LetterBody({
  body,
  highlights = [],
  readHref,
}: {
  body: string;
  highlights?: readonly string[];
  /** The reader; offered whenever something is left out here. */
  readHref?: string;
}) {
  const { t } = useT();
  const { paragraphs, cut } = letterParagraphs(body);
  let offset = 0;
  const parts = paragraphs.map((text) => {
    const at = offset;
    offset += text.length + 1;
    return { at, runs: markRuns(text, highlights) };
  });
  return (
    <div className="ph-letter-body">
      {parts.map(({ at, runs }) => (
        <p key={at}>
          {runs.map((run) =>
            run.marked ? (
              <mark key={run.at}>{run.text}</mark>
            ) : (
              <span key={run.at}>{run.text}</span>
            ),
          )}
        </p>
      ))}
      {parts.length === 0 && <p className="text-ink-2">{t("peopleHome.letter.empty")}</p>}
      {readHref && (
        <Link href={readHref} className="ph-link focus-ring">
          {t(cut ? "peopleHome.letter.whole" : "peopleHome.letter.open")}
          <Icon icon={Icons.disclosure} size={16} />
        </Link>
      )}
    </div>
  );
}

export interface LetterRow {
  key: string;
  who: string;
  text: string;
  time: string;
  href?: string;
  onOpen?: () => void;
}

/** Short rows under the mail: other mail from the person, or the conversation. */
export function LetterRows({ title, rows }: { title: string; rows: readonly LetterRow[] }) {
  if (rows.length === 0) return null;
  const inside = (row: LetterRow) => (
    <>
      <span className="ph-row-who">{row.who}</span>
      <span className="truncate">{row.text}</span>
      <span className="ph-row-time">{row.time}</span>
    </>
  );
  return (
    <section aria-label={title} className="ph-rows">
      <h3>{title}</h3>
      <ul>
        {rows.map((row) => (
          <li key={row.key}>
            {row.href ? (
              <Link href={row.href} className="ph-row focus-ring">
                {inside(row)}
              </Link>
            ) : (
              <button type="button" onClick={row.onOpen} className="ph-row focus-ring">
                {inside(row)}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
