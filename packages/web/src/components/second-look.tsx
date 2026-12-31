"use client";

/**
 * What the mail says that does not hold when checked (`secondLook` of the mail's
 * detail, MAIL_SECOND_LOOK_ENABLED): shown above the text, on Home and in the
 * reader. A note never blocks anything. For a missing file it offers the words
 * to ask for it, which still have to be sent by hand.
 */

import type { SecondLookNote } from "@klorn/contract";
import { translateIn, useT } from "../lib/i18n";
import { mailLanguage } from "../lib/people-home";
import Button from "./ui/button";

function wordsKey(note: SecondLookNote): string {
  return note.kind === "scamAsk" && note.giftCards
    ? "secondLook.giftCards"
    : `secondLook.${note.kind}`;
}

/** Where the notes stand on a page, for the line that leads to them. */
const NOTES_ID = "second-look";

/** A note after which no ready-made answer is offered: first find out who this is. */
export function holdsAnswers(notes: readonly SecondLookNote[] | undefined): boolean {
  return notes?.some(({ kind }) => kind === "scamAsk" || kind === "claimsPast") ?? false;
}

/**
 * Home on a phone: the answers come before the mail, so the notes lie below the
 * fold. This line above the buttons leads there. Hidden where both are in view.
 */
export function SecondLookPointer({ notes }: { notes?: readonly SecondLookNote[] }) {
  const { t } = useT();
  if (!notes?.length) return null;
  return (
    <button
      type="button"
      data-testid="second-look-pointer"
      onClick={() => {
        const target = document.getElementById(NOTES_ID);
        target?.scrollIntoView({ block: "center" });
        target?.focus({ preventScroll: true });
      }}
      className="ph-checks focus-ring"
    >
      {t(notes.length === 1 ? "secondLook.pointer.one" : "secondLook.pointer.many", {
        count: String(notes.length),
      })}
    </button>
  );
}

export function SecondLook({
  notes,
  timeZone,
  text,
  onWrite,
}: {
  notes?: readonly SecondLookNote[];
  timeZone: string;
  /** The mail's own text: the words to send are in its language. */
  text: string;
  /** Opens a reply with these words; absent where none can be written. */
  onWrite?: (words: string) => void;
}) {
  const { t, locale } = useT();
  if (!notes?.length) return null;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(new Date(iso));
  const missingFile = notes.some(({ kind }) => kind === "missingFile");
  return (
    <section
      id={NOTES_ID}
      tabIndex={-1}
      data-testid="second-look"
      aria-label={t("secondLook.title")}
      className="focus-ring flex flex-col gap-2 rounded-control border border-state-warn-line bg-state-warn-bg px-3 py-2 text-role-body text-ink"
    >
      <h2 className="m-0 text-role-label font-semibold">{t("secondLook.title")}</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {notes.map((note) => (
          <li key={note.kind} className="min-w-0 [word-break:keep-all]">
            {t(wordsKey(note), note.kind === "notInCalendar" ? { when: when(note.at) } : undefined)}
          </li>
        ))}
      </ul>
      {missingFile && onWrite && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onWrite(translateIn(mailLanguage(text), "secondLook.missingFile.words"))}
          className="min-h-11 self-start"
        >
          {t("secondLook.missingFile.ask")}
        </Button>
      )}
    </section>
  );
}
