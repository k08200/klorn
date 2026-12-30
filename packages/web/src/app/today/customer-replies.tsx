"use client";

import type { CustomerReply, CustomerReplySource, CustomerUndatedQuote } from "@klorn/contract";
import Link from "next/link";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import Button from "../../components/ui/button";
import type { ConnectedAccount } from "../../lib/connected-accounts";
import { useT } from "../../lib/i18n";
import { rowAccount, senderName } from "../email/_v2/model";
import { BlockError, BlockNote, MailRowsSkeleton, TodayBlock } from "./block";
import type { TimeContext } from "./mail-column";
import {
  isDeadlineNotFoundError,
  useCustomerReplies,
  useSetCustomerReplyDeadline,
  useSetCustomerReplyDone,
} from "./use-today-data";

const QUOTE_STATUS_KEYS = {
  awaitingQuote: "today.customerReplies.quote.awaitingQuote",
  unverified: "today.customerReplies.quote.unverified",
} as const;

/**
 * The address of the mailbox a request arrived in, only when the reply names
 * its source and that source is one of the connected accounts. An older
 * payload without the field, an unknown or removed account, or an account
 * without an address shows nothing rather than a guessed mailbox.
 */
export function replyMailbox(
  reply: Pick<CustomerReply, "linkedInboxAccountId">,
  accounts: readonly ConnectedAccount[],
): string | null {
  const linkedInboxAccountId = reply.linkedInboxAccountId;
  if (linkedInboxAccountId === undefined) return null;
  return rowAccount({ linkedInboxAccountId }, accounts)?.email || null;
}

/** Formats the due instant in the viewer's zone, or shows the raw value if it does not parse. */
function formatDueAt(dateFormat: Intl.DateTimeFormat, dueAt: string): string {
  const date = new Date(dueAt);
  return Number.isNaN(date.getTime()) ? dueAt : dateFormat.format(date);
}

/** Who asked: the name a website form's visitor typed, else the sender. */
const askerName = (item: Pick<CustomerReplySource, "from" | "websiteForm">) =>
  item.websiteForm?.name ?? senderName(item.from);

/** The mail; it opens on the reply unless there is nobody the reply could go to. */
export function requestHref(item: Pick<CustomerReplySource, "emailId" | "websiteForm">): string {
  const mail = `/email/${encodeURIComponent(item.emailId)}?markRead=false&queue=all`;
  const nobody = item.websiteForm?.replyTo === null && !item.websiteForm.choices;
  return nobody ? mail : `${mail}&focus=reply`;
}

/** Where the answer to a website form's request goes, in full, or why it cannot be answered here. */
function FormNote({ item }: { item: Pick<CustomerReplySource, "websiteForm"> }) {
  const { t } = useT();
  const form = item.websiteForm;
  if (!form) return null;
  return (
    <p
      data-testid="customer-reply-form"
      className="mt-1 text-role-caption text-ink [overflow-wrap:anywhere]"
    >
      {form.replyTo
        ? t("today.customerReplies.form.replyTo", { address: form.replyTo })
        : form.choices
          ? t("today.customerReplies.form.choose", { addresses: form.choices.join(", ") })
          : t("today.customerReplies.form.noAddress")}
    </p>
  );
}

interface PageLike {
  replies: CustomerReply[];
  undatedQuotes?: CustomerUndatedQuote[];
}

/**
 * Dated replies (earliest due first, one per thread) and undated quote
 * requests across every loaded page. A thread is listed once: a dated row
 * always wins over an undated one, and the first undated row wins over a
 * later page's copy. Pages from older servers without `undatedQuotes` simply
 * contribute no undated rows.
 */
export function mergeCustomerReplyPages(pages: readonly PageLike[]): {
  replies: CustomerReply[];
  undated: CustomerUndatedQuote[];
} {
  const sorted = pages
    .flatMap((page) => (Array.isArray(page.replies) ? page.replies : []))
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const seen = new Set<string>();
  const replies: CustomerReply[] = [];
  for (const item of sorted) {
    if (seen.has(item.threadKey)) continue;
    seen.add(item.threadKey);
    replies.push(item);
  }
  const undated: CustomerUndatedQuote[] = [];
  for (const page of pages) {
    if (!Array.isArray(page.undatedQuotes)) continue;
    for (const item of page.undatedQuotes) {
      if (seen.has(item.threadKey)) continue;
      seen.add(item.threadKey);
      undated.push(item);
    }
  }
  return { replies, undated };
}

export type WallTimeResult =
  | { ok: true; dueAt: string }
  | { ok: false; reason: "invalid" | "gap" | "ambiguous" };

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00(?:\.0{1,3})?)?$/;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * Converts a `datetime-local` value (minute precision, in the browser's own
 * time zone) to a canonical ISO 8601 UTC instant.
 *
 * `new Date(y, m, d, h, min)` silently moves a wall time that falls in a DST
 * gap (spring forward) and silently picks one side of a repeated wall time
 * (fall back), so it is not used directly. Instead every UTC offset the zone
 * uses within ±36h of the wall time is tried; a candidate counts only if it
 * reads back as exactly the entered wall time. No candidate is a gap, more
 * than one is an ambiguous overlap — both are rejected rather than guessed.
 */
export function localWallTimeToUtc(value: string): WallTimeResult {
  const match = WALL_TIME.exec(value.trim());
  if (!match) return { ok: false, reason: "invalid" };
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (year < 1000 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59) {
    return { ok: false, reason: "invalid" };
  }
  // The wall time read as if it were UTC (setUTCFullYear keeps years < 100 literal).
  const wall = new Date(0);
  wall.setUTCFullYear(year, month - 1, day);
  wall.setUTCHours(hour, minute, 0, 0);
  if (wall.getUTCMonth() !== month - 1 || wall.getUTCDate() !== day) {
    return { ok: false, reason: "invalid" };
  }
  const wallMs = wall.getTime();
  const offsets = new Set<number>();
  for (const probe of [-36, -24, -12, -6, 0, 6, 12, 24, 36]) {
    offsets.add(new Date(wallMs + probe * HOUR_MS).getTimezoneOffset());
  }
  const matches = new Set<number>();
  for (const offset of offsets) {
    const candidate = new Date(wallMs + offset * MINUTE_MS);
    if (
      candidate.getFullYear() === year &&
      candidate.getMonth() === month - 1 &&
      candidate.getDate() === day &&
      candidate.getHours() === hour &&
      candidate.getMinutes() === minute
    ) {
      matches.add(candidate.getTime());
    }
  }
  if (matches.size === 0) return { ok: false, reason: "gap" };
  if (matches.size > 1) return { ok: false, reason: "ambiguous" };
  const [instant] = [...matches] as [number];
  const dueAt = new Date(instant).toISOString();
  // Only a four-digit-year instant is canonical ("2026-12-15T08:00:00.000Z").
  if (dueAt.length !== 24) return { ok: false, reason: "invalid" };
  return { ok: true, dueAt };
}

/** The browser's IANA zone: the zone a `datetime-local` value is entered in. */
function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

interface SavedNotice {
  threadKey: string;
  dueAt: string;
  /** When the save was confirmed (ms), to tell a later list refetch from an earlier one. */
  savedAt: number;
}

interface CustomerRepliesProps {
  time: TimeContext;
  accounts: readonly ConnectedAccount[];
}

export function CustomerReplies({ time, accounts }: CustomerRepliesProps) {
  const { t } = useT();
  const query = useCustomerReplies();
  const pages = query.data?.pages ?? [];
  const incomplete = pages.some((page) => page.gmailCheckIncomplete);
  const stillReading = pages[0]?.stillReading === true;
  const { replies, undated } = mergeCustomerReplyPages(pages);
  const [saved, setSaved] = useState<SavedNotice | null>(null);
  const [closed, setClosed] = useState<CustomerReplySource | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The saved row usually leaves the list; keep focus on its confirmation.
    if (saved) noticeRef.current?.focus();
  }, [saved]);
  const day = { month: "short", day: "numeric", year: "numeric" } as const;
  /** For a deadline whose mail names no hour. */
  const dayFormat = new Intl.DateTimeFormat(time.locale, { timeZone: time.timeZone, ...day });
  const dateFormat = new Intl.DateTimeFormat(time.locale, {
    timeZone: time.timeZone,
    ...day,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  // "Appears when due" is claimed only from a complete list fetched after the
  // save that no longer holds the row. While refetching, or after a failed or
  // partial refetch, a missing row proves nothing: only the saved instant shows.
  const refreshedAfterSave =
    !!saved &&
    query.dataUpdatedAt > saved.savedAt &&
    !query.isFetching &&
    !query.isError &&
    !incomplete;
  const savedLater =
    refreshedAfterSave && !!saved && !replies.some((item) => item.threadKey === saved.threadKey);
  return (
    <TodayBlock headingId="today-customer-replies" title={t("today.customerReplies.title")}>
      {query.isLoading && <MailRowsSkeleton rows={2} label={t("today.mail.loading")} />}
      {query.isError || incomplete ? (
        <BlockError
          inset
          message={t("today.customerReplies.error")}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {saved ? (
        <div
          ref={noticeRef}
          tabIndex={-1}
          role="status"
          data-testid="customer-reply-deadline-saved"
          className="focus-ring flex flex-wrap items-center gap-2 px-[18px] py-2 text-role-caption text-ink"
        >
          <span className="min-w-0 flex-1 break-words">
            {t(
              savedLater
                ? "today.customerReplies.undated.savedLater"
                : "today.customerReplies.undated.saved",
              { when: formatDueAt(dateFormat, saved.dueAt) },
            )}
          </span>
          <Button variant="ghost" size="sm" onClick={() => setSaved(null)}>
            {t("today.customerReplies.undated.dismiss")}
          </Button>
        </div>
      ) : null}
      {closed ? (
        <ClosedNotice key={closed.emailId} item={closed} onDismiss={() => setClosed(null)} />
      ) : null}
      {!query.isLoading &&
        !query.isError &&
        !incomplete &&
        !query.hasNextPage &&
        !stillReading &&
        replies.length === 0 &&
        undated.length === 0 && <BlockNote inset>{t("today.customerReplies.empty")}</BlockNote>}
      <ul className="divide-y divide-hairline">
        {replies.map((item) => {
          const quoteKey = item.quoteStatus ? QUOTE_STATUS_KEYS[item.quoteStatus] : undefined;
          const mailbox = replyMailbox(item, accounts);
          return (
            <li key={item.emailId}>
              <Link
                className="focus-ring block px-[18px] py-3 hover:bg-surface-hover focus-visible:-outline-offset-2"
                href={requestHref(item)}
              >
                <p className="break-words text-role-label font-semibold text-ink">
                  {askerName(item)} · {item.subject || t("today.mail.noSubject")}
                </p>
                {mailbox ? (
                  <p
                    data-testid="customer-reply-mailbox"
                    className="mt-1 break-words text-role-caption text-ink-muted"
                  >
                    {t("mailV2.reader.account", { account: mailbox })}
                  </p>
                ) : null}
                <p className="mt-1 break-words text-role-caption text-ink-muted">{item.reason}</p>
                <FormNote item={item} />
                <p className="mt-1 break-words text-role-caption text-ink">
                  {t(item.overdue ? "today.customerReplies.overdue" : "today.customerReplies.due")}{" "}
                  ·{" "}
                  <time dateTime={item.dueAt}>
                    {formatDueAt(item.dueTimeKnown === false ? dayFormat : dateFormat, item.dueAt)}
                  </time>{" "}
                  · <span>{item.deadline}</span>
                </p>
                {quoteKey ? (
                  <p className="mt-1 break-words text-role-caption text-ink-muted">{t(quoteKey)}</p>
                ) : null}
              </Link>
              {item.canMarkDone ? (
                <div className="px-[18px] pb-3">
                  <MarkDone item={item} onDone={setClosed} />
                </div>
              ) : null}
            </li>
          );
        })}
        {undated.map((item) => (
          <UndatedQuoteRow
            key={item.emailId}
            item={item}
            accounts={accounts}
            displayTimeZone={time.timeZone}
            onDone={setClosed}
            onSaved={(dueAt) => setSaved({ threadKey: item.threadKey, dueAt, savedAt: Date.now() })}
          />
        ))}
      </ul>
      {stillReading && !query.isError ? (
        <BlockNote inset>{t("today.customerReplies.stillReading")}</BlockNote>
      ) : null}
      {query.hasNextPage && (
        <div className="border-t border-line-soft px-[18px] py-2">
          <Button disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
            {t(query.isFetchingNextPage ? "today.mail.loading" : "today.customerReplies.older")}
          </Button>
        </div>
      )}
    </TodayBlock>
  );
}

interface MarkDoneProps {
  item: CustomerReplySource;
  onDone: (item: CustomerReplySource) => void;
}

/**
 * The user closes a request Klorn cannot prove answered: an IMAP mail answered
 * in another app, or a Gmail thread (`doneScope: "thread"`), e.g. a quote that
 * was delivered but not detected.
 */
function MarkDone({ item, onDone }: MarkDoneProps) {
  const { t } = useT();
  const mutation = useSetCustomerReplyDone();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <span className="break-words text-role-caption text-ink-muted">
        {t(
          item.doneScope === "thread"
            ? "today.customerReplies.done.questionThread"
            : "today.customerReplies.done.question",
        )}
      </span>
      <Button
        variant="secondary"
        size="sm"
        loading={mutation.isPending}
        onClick={() =>
          mutation.mutate({ emailId: item.emailId, done: true }, { onSuccess: () => onDone(item) })
        }
      >
        {t("today.customerReplies.done.mark")}
      </Button>
      {mutation.isError ? (
        <p role="alert" className="break-words text-role-caption text-state-danger-ink">
          {t("today.customerReplies.done.error")}
        </p>
      ) : null}
    </div>
  );
}

/** Says which request was closed, takes focus from the row that left, and can bring it back. */
function ClosedNotice({ item, onDismiss }: { item: CustomerReplySource; onDismiss: () => void }) {
  const { t } = useT();
  const mutation = useSetCustomerReplyDone();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="status"
      data-testid="customer-reply-closed"
      className="focus-ring flex flex-wrap items-center gap-2 px-[18px] py-2 text-role-caption text-ink"
    >
      <span className="min-w-0 flex-1 break-words">
        {mutation.isError
          ? t("today.customerReplies.done.error")
          : t("today.customerReplies.done.closed", { name: askerName(item) })}
      </span>
      <Button
        variant="secondary"
        size="sm"
        loading={mutation.isPending}
        onClick={() =>
          mutation.mutate({ emailId: item.emailId, done: false }, { onSuccess: onDismiss })
        }
      >
        {t("today.customerReplies.done.undo")}
      </Button>
      <Button variant="ghost" size="sm" onClick={onDismiss}>
        {t("today.customerReplies.undated.dismiss")}
      </Button>
    </div>
  );
}

type FormError = "required" | "gap" | "ambiguous" | "saveError" | "notFound";

const FORM_ERROR_KEYS: Record<FormError, string> = {
  required: "today.customerReplies.undated.required",
  gap: "today.customerReplies.undated.gap",
  ambiguous: "today.customerReplies.undated.ambiguous",
  saveError: "today.customerReplies.undated.saveError",
  notFound: "today.customerReplies.undated.notFound",
};

interface UndatedQuoteRowProps {
  item: CustomerUndatedQuote;
  accounts: readonly ConnectedAccount[];
  displayTimeZone: string;
  onSaved: (dueAt: string) => void;
  onDone: (item: CustomerReplySource) => void;
}

/**
 * An undated quote request: the same link to the original mail as a dated
 * row, then — outside the link — a small form to set the deadline. The input
 * is a native `datetime-local`, read in the browser's own zone, which is
 * always shown and called out when it differs from Today's display zone.
 */
function UndatedQuoteRow({
  item,
  accounts,
  displayTimeZone,
  onSaved,
  onDone,
}: UndatedQuoteRowProps) {
  const { t } = useT();
  const mutation = useSetCustomerReplyDeadline();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<FormError | null>(null);
  const [zone, setZone] = useState("UTC");
  const inputRef = useRef<HTMLInputElement>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const ids = useId();
  const headingId = `${ids}-review`;
  const inputId = `${ids}-input`;
  const zoneId = `${ids}-zone`;
  const errorId = `${ids}-error`;
  const quoteKey = item.quoteStatus ? QUOTE_STATUS_KEYS[item.quoteStatus] : undefined;
  const mailbox = replyMailbox(item, accounts);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      // Back to "Set deadline", the only button shown when not editing.
      reviewRef.current?.querySelector("button")?.focus();
    }
  }, [editing]);

  const open = () => {
    setZone(browserTimeZone());
    setError(null);
    setEditing(true);
  };
  const cancel = () => {
    mutation.reset();
    setValue("");
    setError(null);
    restoreFocus.current = true;
    setEditing(false);
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mutation.isPending) return;
    if (!value) {
      setError("required");
      return;
    }
    const result = localWallTimeToUtc(value);
    if (!result.ok) {
      setError(result.reason === "invalid" ? "required" : result.reason);
      return;
    }
    setError(null);
    try {
      const saved = await mutation.mutateAsync({ emailId: item.emailId, dueAt: result.dueAt });
      onSaved(saved.dueAt);
    } catch (err) {
      setError(isDeadlineNotFoundError(err) ? "notFound" : "saveError");
    }
  };

  return (
    <li>
      <Link
        className="focus-ring block px-[18px] pt-3 pb-2 hover:bg-surface-hover focus-visible:-outline-offset-2"
        href={requestHref(item)}
      >
        <p className="break-words text-role-label font-semibold text-ink">
          {askerName(item)} · {item.subject || t("today.mail.noSubject")}
        </p>
        {mailbox ? (
          <p
            data-testid="customer-reply-mailbox"
            className="mt-1 break-words text-role-caption text-ink-muted"
          >
            {t("mailV2.reader.account", { account: mailbox })}
          </p>
        ) : null}
        <p className="mt-1 break-words text-role-caption text-ink-muted">{item.reason}</p>
        <FormNote item={item} />
        {quoteKey ? (
          <p className="mt-1 break-words text-role-caption text-ink-muted">{t(quoteKey)}</p>
        ) : null}
      </Link>
      <div ref={reviewRef} className="px-[18px] pb-3" data-testid="customer-reply-undated">
        <p id={headingId} className="break-words text-role-caption font-semibold text-ink">
          {t("today.customerReplies.undated.needsReview")}
        </p>
        {editing ? (
          <form
            aria-labelledby={headingId}
            noValidate
            onSubmit={(event) => void submit(event)}
            className="mt-2 flex flex-col gap-2"
          >
            <label htmlFor={inputId} className="text-role-caption text-ink">
              {t("today.customerReplies.undated.input")}
            </label>
            <input
              ref={inputRef}
              id={inputId}
              type="datetime-local"
              step={60}
              value={value}
              disabled={mutation.isPending}
              aria-invalid={error === "required" || error === "gap" || error === "ambiguous"}
              aria-describedby={error ? `${zoneId} ${errorId}` : zoneId}
              onChange={(event) => {
                setValue(event.target.value);
                if (error) setError(null);
              }}
              className="focus-ring min-h-9 w-full max-w-xs rounded-control border border-line-strong bg-surface-panel px-2 text-role-label text-ink"
            />
            <p id={zoneId} className="break-words text-role-caption text-ink-muted">
              {zone === displayTimeZone
                ? t("today.customerReplies.undated.timeZone", { zone })
                : t("today.customerReplies.undated.zoneMismatch", {
                    zone,
                    display: displayTimeZone,
                  })}
            </p>
            {error ? (
              <p
                id={errorId}
                role="alert"
                className="break-words text-role-caption text-state-danger-ink"
              >
                {t(FORM_ERROR_KEYS[error], { zone })}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" loading={mutation.isPending}>
                {t("today.customerReplies.undated.save")}
              </Button>
              <Button variant="secondary" size="sm" disabled={mutation.isPending} onClick={cancel}>
                {t("today.customerReplies.undated.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            aria-describedby={headingId}
            onClick={open}
          >
            {t("today.customerReplies.undated.set")}
          </Button>
        )}
        {item.canMarkDone && !editing ? <MarkDone item={item} onDone={onDone} /> : null}
      </div>
    </li>
  );
}
