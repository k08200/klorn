"use client";

import type { ChecklistSuggestion } from "@klorn/contract";
import Link from "next/link";
import { dueHead } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import type { Checklist } from "./use-checklist";

/** What Klorn read in mail as the user's to do. Not on the list until they say so. */
export function Suggestions({
  suggestions,
  today,
  answer,
}: {
  suggestions: readonly ChecklistSuggestion[];
  today: string;
  answer: Checklist["answer"];
}) {
  const { t, locale } = useT();
  if (suggestions.length === 0) return null;
  return (
    <section aria-labelledby="ck-suggestions" className="ck-group ck-suggestions">
      <h2 id="ck-suggestions" tabIndex={-1}>
        {t("checklist.suggestions")}
      </h2>
      <p className="ck-hint">{t("checklist.suggestions.hint")}</p>
      <ul>
        {suggestions.map((one) => (
          <li key={one.id} className="ck-row" data-testid="checklist-suggestion">
            <div className="ck-what">
              <p id={`ck-s-${one.id}`} className="ck-title">
                {one.title}
              </p>
              <p className="ck-meta">
                {one.due && <span>{dueHead(one.due, today, locale)}</span>}
                {one.from && <span>{one.from}</span>}
              </p>
              {one.evidence && <blockquote className="ck-quote">{one.evidence}</blockquote>}
              {one.mailId && (
                <Link
                  href={`/email/${encodeURIComponent(one.mailId)}?markRead=false&queue=all`}
                  aria-describedby={`ck-s-${one.id}`}
                  className="ck-mail focus-ring"
                >
                  {t("checklist.suggestions.mail")}
                </Link>
              )}
            </div>
            <div className="ck-side">
              <button
                type="button"
                onClick={() => void answer(one, true)}
                aria-describedby={`ck-s-${one.id}`}
                className="ck-text focus-ring"
              >
                {t("checklist.add")}
              </button>
              <button
                type="button"
                onClick={() => void answer(one, false)}
                aria-describedby={`ck-s-${one.id}`}
                className="ck-text focus-ring"
              >
                {t("checklist.suggestions.no")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
