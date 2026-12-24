"use client";

/**
 * Auto-delete on Home and Mail: one question at a time about a sender Klorn is
 * unsure of, and on Home one line saying how much went to Trash. Renders nothing
 * when there is neither.
 */

import Link from "next/link";
import { useT } from "../lib/i18n";
import { senderLabel, type TidyQuestion } from "../lib/mail-tidy";
import { useMailTidy } from "../lib/use-mail-tidy";
import Button from "./ui/button";

export const TIDY_SETTINGS_HREF = "/settings/lanes#auto-delete";

const STOPPED_SHOWN_MS = 7 * 86_400_000;

/** Home says that it stopped for a week; Settings says it until it is on again. */
function stoppedLately(stoppedAt: string | null): boolean {
  return stoppedAt !== null && Date.now() - Date.parse(stoppedAt) < STOPPED_SHOWN_MS;
}

export function TidyQuestionCard({
  question,
  busy,
  quiet = false,
  onChoose,
}: {
  question: TidyQuestion;
  busy: boolean;
  /** The page has its own primary button. */
  quiet?: boolean;
  onChoose: (choice: "DELETE" | "KEEP") => void;
}) {
  const { t, locale } = useT();
  const sender = senderLabel(question);
  const count = new Intl.NumberFormat(locale).format(question.count);
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="break-words text-role-body font-medium text-ink">
          {t("mailTidy.ask.title", { sender })}
        </p>
        <p className="text-role-caption text-ink-2">{t("mailTidy.ask.body")}</p>
        {question.subjects.length > 0 && (
          <p className="truncate text-role-caption text-ink-3">
            {t("mailTidy.ask.recent", { count })} · {question.subjects.join(" · ")}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => onChoose("KEEP")}
          aria-label={t("mailTidy.ask.keep.aria", { sender })}
          className="min-h-11"
        >
          {t("mailTidy.ask.keep")}
        </Button>
        <Button
          variant={quiet ? "secondary" : "primary"}
          disabled={busy}
          onClick={() => onChoose("DELETE")}
          aria-label={t("mailTidy.ask.delete.aria", { sender })}
          className="min-h-11"
        >
          {t("mailTidy.ask.delete")}
        </Button>
      </div>
    </div>
  );
}

export function MailTidyNotice({
  summary = false,
  quiet = false,
  className = "",
}: {
  summary?: boolean;
  /** Both answers are plain buttons, where the page has its own primary one. */
  quiet?: boolean;
  /** Outer margin, where the page has no padding of its own. */
  className?: string;
}) {
  const { t, locale } = useT();
  const { data, busy, choose } = useMailTidy();
  const question = data?.questions[0];
  const stopped = summary && stoppedLately(data?.stoppedAt ?? null);
  const moved = summary ? (data?.movedLastDay ?? 0) : 0;
  if (!question && !stopped && moved === 0) return null;
  return (
    <section
      aria-label={t("mailTidy.title")}
      className={`flex flex-col gap-3 rounded-card border border-hairline bg-surface-panel px-4 py-3 ${className}`}
    >
      {stopped && (
        <p className="text-role-body text-ink">
          {t("mailTidy.stopped")}{" "}
          <Link href={TIDY_SETTINGS_HREF} className="focus-ring rounded-chip font-medium underline">
            {t("mailTidy.stopped.settings")}
          </Link>
        </p>
      )}
      {moved > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 text-role-body text-ink-2">
          {t(moved === 1 ? "mailTidy.summary.one" : "mailTidy.summary.many", {
            count: new Intl.NumberFormat(locale).format(moved),
          })}
          <Link href={TIDY_SETTINGS_HREF} className="focus-ring rounded-chip font-medium underline">
            {t("mailTidy.summary.review")}
          </Link>
        </p>
      )}
      {question && (
        <TidyQuestionCard
          question={question}
          busy={busy}
          quiet={quiet}
          onChoose={(choice) => void choose(question, choice)}
        />
      )}
    </section>
  );
}
