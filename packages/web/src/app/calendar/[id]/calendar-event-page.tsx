"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import AuthGuard from "../../../components/auth-guard";
import { allDayRange } from "../../../components/calendar/day-keys";
import { addDays } from "../../../components/calendar/zoned-time";
import { ProFeatureNotice } from "../../../components/pro-feature-notice";
import ErrorAlert from "../../../components/ui/error-alert";
import { apiFetch } from "../../../lib/api";
import { isEntitlementRefusal } from "../../../lib/entitlement";
import { useT } from "../../../lib/i18n";
import { safeMeetingHref } from "../../../lib/meeting-link";
import { captureClientError } from "../../../lib/sentry";
import { useRouteParam } from "../../../lib/use-route-param";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";

type Readiness = "ready" | "watch" | "needs_review";

interface CalendarEvent {
  id: string;
  title: string;
  description: string | null;
  startTime: string;
  endTime: string;
  location: string | null;
  meetingLink: string | null;
  allDay: boolean;
  color: string | null;
  googleId: string | null;
  /** Present (true) on a linked calendar's event: a read-only mirror (step C7). */
  readOnly?: boolean;
  /** The linked account's email, on a linked event only. */
  sourceLabel?: string;
}

interface PrepEmail {
  id: string;
  from: string;
  subject: string;
  snippet: string | null;
  receivedAt: string;
  isRead: boolean;
}

interface PrepTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
}

interface PrepCommitment {
  id: string;
  title: string;
  owner: string;
  dueAt: string | null;
  dueText: string | null;
  confidence: number;
}

interface PrepPack {
  generatedAt: string;
  readiness: Readiness;
  checklist: string[];
  relatedEmails: PrepEmail[];
  openTasks: PrepTask[];
  openCommitments: PrepCommitment[];
}

const READINESS_META: Record<Readiness, { labelKey: string; className: string }> = {
  ready: {
    labelKey: "calendar.prep.ready",
    className: "bg-emerald-500/10 text-state-ok-ink ring-1 ring-inset ring-emerald-500/20",
  },
  watch: {
    labelKey: "calendar.prep.watch",
    className: "bg-amber-500/10 text-state-warn-ink ring-1 ring-inset ring-amber-500/20",
  },
  needs_review: {
    labelKey: "calendar.prep.needsReview",
    className: "bg-rose-500/10 text-rose-600 ring-1 ring-inset ring-rose-500/20",
  },
};

// ─── Sender display (file-local copies of the email flagship's monogram
// avatar helpers — kept local on purpose, no cross-page import) ────────────

/** "Jane Doe <jane@x.com>" → "Jane Doe"; bare addresses stay as-is. */
function senderName(from: string): string {
  const match = /^"?([^"<]+)"?\s*</.exec(from);
  return (match ? match[1] : from).trim();
}

// Latin ("Jamie Rivera" → JR), single-word senders ("Stripe" → S), and CJK
// names (first grapheme). Falls back to "@" for empty/degenerate strings.
function senderInitials(name: string): string {
  const words = name
    .replace(/["'()[\]]/g, "")
    .split(/[\s·|,]+/)
    .filter(Boolean);
  if (words.length === 0) return "@";
  const initials = words
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return initials.toUpperCase();
}

// Deterministic gradient per sender so the same sender always gets the same
// color (recognition over decoration). Simple 31-hash over the name.
const AVATAR_GRADIENTS = [
  "from-accent-light to-blue-500",
  "from-teal-400 to-emerald-500",
  "from-indigo-500 to-violet-600",
  "from-amber-400 to-orange-500",
  "from-rose-400 to-pink-500",
  "from-cyan-400 to-sky-600",
  "from-slate-600 to-slate-800",
];

function avatarGradient(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

// `timeZone` is the user's stored IANA zone — never rely on the browser
// default. 24-hour format keeps AM/PM ambiguity out of the rendered range.
function formatRange(
  start: string,
  end: string,
  allDay: boolean,
  timeZone: string,
  locale: string,
): string {
  const s = new Date(start);
  const e = new Date(end);
  if (allDay) {
    // D1: an all-day event's days are its UTC dates (read in the zone, "Jun 1"
    // showed as May 31 in Los Angeles). A multi-day event shows both ends.
    const range = allDayRange({ startTime: start, endTime: end }, timeZone);
    if (range) {
      const fmt = new Intl.DateTimeFormat(locale, {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
      const first = new Date(`${range.first}T12:00:00Z`);
      const last = new Date(`${addDays(range.endExclusive, -1)}T12:00:00Z`);
      return range.first === addDays(range.endExclusive, -1)
        ? fmt.format(first)
        : `${fmt.format(first)} – ${fmt.format(last)}`;
    }
    return s.toLocaleDateString(locale, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone,
    });
  }
  const sameLocalDay =
    s.toLocaleDateString("en-CA", { timeZone }) === e.toLocaleDateString("en-CA", { timeZone });
  const dateStr = s.toLocaleDateString(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone,
  });
  const startTime = s.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  });
  const endTime = e.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  });
  if (sameLocalDay) {
    return `${dateStr} · ${startTime} – ${endTime}`;
  }
  const longRange = (d: Date) =>
    d.toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone,
    });
  return `${longRange(s)} → ${longRange(e)}`;
}

function ExternalLinkIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

/** The join link, only when it is an https URL (lib/meeting-link). The link is
 *  invite data anyone can set, so anything else stays inert text, never a link. */
function MeetingLinkLine({ link }: { link: string }) {
  const { t } = useT();
  const href = safeMeetingHref(link);
  if (!href) {
    return <p className="mt-2 break-all text-role-caption text-ink-dim">{link}</p>;
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 inline-flex items-center gap-1 text-role-caption text-accent-deep hover:text-accent-deep"
    >
      {t("calendar.joinMeeting")}
      <ExternalLinkIcon />
    </a>
  );
}

function CalendarEventDetail({ id }: { id: string }) {
  const router = useRouter();
  const { t, locale } = useT();
  const userTimezone = useDisplayTimeZone();
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [pack, setPack] = useState<PrepPack | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Deleting is Pro: "pro" shows the upgrade notice, "failed" a plain error.
  const [deleteError, setDeleteError] = useState<"pro" | "failed" | null>(null);

  const load = useCallback(() => {
    Promise.all([
      apiFetch<CalendarEvent>(`/api/calendar/${id}`),
      apiFetch<PrepPack>(`/api/calendar/${id}/prep-pack`).catch(() => null),
    ])
      .then(([ev, pk]) => {
        setEvent(ev);
        setPack(pk);
      })
      .catch((err) => {
        captureClientError(err, { scope: "calendar-detail.load" });
        setError(t("calendar.eventNotFound"));
      })
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiFetch(`/api/calendar/${id}`, { method: "DELETE" });
      router.push("/calendar");
    } catch (err) {
      if (isEntitlementRefusal(err)) {
        setDeleteError("pro");
      } else {
        captureClientError(err, { scope: "calendar-detail.delete" });
        setDeleteError("failed");
      }
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-8">
        <div className="h-32 animate-pulse rounded-card border border-line bg-surface-raised" />
        <div className="mt-4 h-40 animate-pulse rounded-card border border-line bg-surface-raised" />
      </div>
    );
  }

  if (error || !event) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-12 text-center">
        <p className="text-role-body text-ink-mid">{error ?? t("calendar.eventNotFound")}</p>
        <Link
          href="/calendar"
          className="mt-3 inline-block text-role-caption text-accent-deep hover:underline"
        >
          {t("calendar.backToCalendar")}
        </Link>
      </div>
    );
  }

  const readiness = pack ? READINESS_META[pack.readiness] : null;

  return (
    <div className="min-h-dvh">
      <div className="mx-auto max-w-3xl px-6 py-6">
        <Link
          href="/calendar"
          className="mb-4 inline-flex items-center gap-1 text-role-caption text-ink-dim hover:text-ink-mid"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
          {t("nav.calendar")}
        </Link>

        {/* Header */}
        <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="break-words text-role-title text-ink">{event.title}</h1>
              <p className="mt-1 text-role-meta text-ink-mid">
                {formatRange(event.startTime, event.endTime, event.allDay, userTimezone, locale)}
              </p>
              {event.location && (
                <p className="mt-1 break-words text-role-caption text-ink-dim">
                  📍 {event.location}
                </p>
              )}
              {event.readOnly && (
                <p className="mt-1 break-words text-role-caption text-ink-dim">
                  {event.sourceLabel?.trim() || t("calendar.linkedSource")} ·{" "}
                  {t("calendar.readOnlyHint")}
                </p>
              )}
              {event.meetingLink && <MeetingLinkLine link={event.meetingLink} />}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {/* A linked calendar's event is a read-only mirror: the server refuses
                  the delete (409), so the control is not offered (step C7). */}
              {event.readOnly ? null : confirmDelete ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="ease-strong rounded-control px-2 py-1 text-role-caption text-ink-dim transition duration-150 hover:text-ink-muted focus-ring min-h-9 min-w-9"
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={deleting}
                    className="ease-strong rounded-control border border-state-danger-line bg-state-danger-bg px-2 py-1 text-role-caption font-medium text-state-danger-ink transition duration-150 hover:bg-state-danger-bg active:scale-[0.97] disabled:opacity-50 focus-ring min-h-9 min-w-9"
                  >
                    {deleting ? t("calendar.deleting") : t("common.delete")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="ease-strong rounded-control p-1.5 text-slate-300 transition duration-150 hover:text-state-danger-ink focus-ring min-h-9 min-w-9"
                  aria-label={t("calendar.deleteEvent")}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {deleteError === "pro" && (
            <ProFeatureNotice messageKey="proFeature.calendar" className="mt-3" />
          )}
          {deleteError === "failed" && (
            <ErrorAlert className="mt-3">{t("calendar.error.delete")}</ErrorAlert>
          )}

          {event.description && (
            <p className="mt-4 whitespace-pre-wrap rounded-control border border-line bg-surface-raised p-3 text-role-meta leading-6 text-ink-mid">
              {event.description}
            </p>
          )}
        </section>

        {/* Prep pack */}
        {pack && (
          <section className="panel-elevated mt-6 rounded-card border border-line/70 bg-surface-panel p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-role-caption font-semibold uppercase tracking-widest text-accent-deep">
                  {t("calendar.prep.title")}
                </p>
                <p className="mt-0.5 text-role-caption text-ink-mid">
                  {t("calendar.prep.counts", {
                    mail: String(pack.relatedEmails.length),
                    tasks: String(pack.openTasks.length),
                    commitments: String(pack.openCommitments.length),
                  })}
                </p>
              </div>
              {readiness && (
                <span
                  className={`rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${readiness.className}`}
                >
                  {t(readiness.labelKey)}
                </span>
              )}
            </div>

            {pack.checklist.length > 0 && (
              <ul className="divide-y divide-line-soft overflow-hidden rounded-control border border-line-soft">
                {pack.checklist.map((item) => (
                  <li key={item} className="row-wash px-3 py-2 text-role-caption text-ink-mid">
                    {item}
                  </li>
                ))}
              </ul>
            )}

            {pack.relatedEmails.length > 0 && (
              <div className="mt-5">
                <p className="mb-2 text-role-caption font-semibold uppercase tracking-widest text-ink-dim">
                  {t("calendar.prep.relatedMail")}
                </p>
                <ul className="divide-y divide-line-soft overflow-hidden rounded-control border border-line-soft">
                  {pack.relatedEmails.map((m) => {
                    const name = senderName(m.from);
                    return (
                      <li key={m.id} className="row-wash relative text-role-caption">
                        {!m.isRead && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-0 h-full w-[3px] bg-accent-light"
                          />
                        )}
                        <Link
                          href={`/email/${m.id}`}
                          className="flex items-start gap-3 p-3 transition duration-150"
                        >
                          <span
                            aria-hidden="true"
                            className={`avatar-ring mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-role-caption font-semibold text-white ${avatarGradient(name)}`}
                          >
                            {senderInitials(name)}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block break-words font-medium text-ink">
                              {m.subject}
                            </span>
                            <span className="mt-0.5 block truncate text-role-caption text-ink-dim">
                              {name}
                            </span>
                            {m.snippet && (
                              <span className="mt-1 line-clamp-2 block text-role-caption text-ink-dim">
                                {m.snippet}
                              </span>
                            )}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {pack.openTasks.length > 0 && (
              <div className="mt-5">
                <p className="mb-2 text-role-caption font-semibold uppercase tracking-widest text-ink-dim">
                  {t("calendar.prep.openTasks")}
                </p>
                <ul className="divide-y divide-line-soft overflow-hidden rounded-control border border-line-soft">
                  {pack.openTasks.map((t) => (
                    <li key={t.id} className="row-wash px-3 py-2 text-role-caption text-ink-mid">
                      {t.title}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {pack.openCommitments.length > 0 && (
              <div className="mt-5">
                <p className="mb-2 text-role-caption font-semibold uppercase tracking-widest text-ink-dim">
                  {t("calendar.prep.openCommitments")}
                </p>
                <ul className="divide-y divide-line-soft overflow-hidden rounded-control border border-line-soft">
                  {pack.openCommitments.map((c) => (
                    <li key={c.id} className="row-wash px-3 py-2 text-role-caption text-ink-mid">
                      <span
                        className={`mr-2 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ${
                          c.owner === "USER"
                            ? "bg-accent/10 text-accent-deep ring-1 ring-inset ring-accent/20"
                            : "bg-surface-hover text-ink-mid"
                        }`}
                      >
                        {c.owner === "USER"
                          ? t("calendar.prep.iOwe")
                          : c.owner === "COUNTERPARTY"
                            ? t("calendar.prep.theyOwe")
                            : "—"}
                      </span>
                      {c.title}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

export default function CalendarEventPage() {
  const id = useRouteParam("id", "/calendar/");
  if (!id) return null;
  return (
    <AuthGuard>
      <CalendarEventDetail id={id} />
    </AuthGuard>
  );
}
