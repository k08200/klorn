/**
 * Unified search (plan stage 2, Q13), opened from the round search button
 * beside the tab bar (or the rail / sidebar): one field over mail, people,
 * calendar and files, with recent searches while the field is empty.
 * Choosing a result goes to it and closes the sheet; nothing here acts on
 * mail. A source that is off (files while Drive is dark) simply has no
 * section.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useEvents } from "../../api/queries";
import { getServices } from "../../app/services";
import { formatClock } from "../../i18n/format";
import { useI18n } from "../../i18n/I18nProvider";
import { useRouter } from "../../router/Router";
import { Icon } from "../../ui/Icon";
import { MailGlyph } from "../../ui/MailGlyph";
import { Sheet } from "../../ui/Sheet";
import { allDayRange } from "../calendar/model";
import { senderLabel, splitSender } from "../mail/model";
import { requestMailSearch } from "../mail/search-request";
import { eventsMatching, peopleOf, searchable, searchWindow } from "./model";
import {
  clearRecent,
  forgetSearch,
  loadRecent,
  rememberSearch,
  useRecentSearches,
} from "./recent-searches";
import "./search.css";

function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function useDebounced(value: string, ms = 250): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function SearchSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, intlTag } = useI18n();
  const { navigate } = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState("");
  const query = useDebounced(input.trim());
  const active = open && searchable(query);
  const recent = useRecentSearches();

  useEffect(() => {
    if (open) void loadRecent();
    else setInput("");
  }, [open]);

  const mail = useQuery({
    queryKey: ["search", "mail", query],
    queryFn: ({ signal }) =>
      getServices().ep.mail.list({ search: query, inbox: "all" }, { signal }),
    enabled: active,
    staleTime: 30_000,
  });
  const files = useQuery({
    queryKey: ["search", "files", query],
    queryFn: ({ signal }) => getServices().ep.files.list({ q: query, limit: 4 }, { signal }),
    enabled: active,
    staleTime: 30_000,
    retry: false,
  });
  // Opened once per session; the window is whole days, so the key is stable.
  const [now] = useState(() => new Date());
  const range = useMemo(() => searchWindow(now), [now]);
  const events = useEvents(range.start, range.end);

  const rows = mail.data?.emails ?? [];
  const people = useMemo(() => peopleOf(rows, query), [rows, query]);
  const eventHits = useMemo(
    () => (active ? eventsMatching(events.data ?? [], query, now) : []),
    [active, events.data, query, now],
  );
  const fileHits = (files.data?.files ?? []).slice(0, 4);
  const mailHits = rows.slice(0, 5);

  const go = (run: () => void) => {
    rememberSearch(query || input);
    onClose();
    run();
  };
  const seeAllMail = (q: string) =>
    go(() => {
      requestMailSearch(q);
      navigate({ name: "mail" });
    });

  const loading = active && (mail.isPending || (files.isPending && !files.isError));
  const nothing =
    active &&
    !loading &&
    mailHits.length + people.length + eventHits.length + fileHits.length === 0;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("search.title")}
      hideTitle
      size="full"
      className="search-sheet"
      initialFocus={() => inputRef.current}
    >
      <form
        className="search-field"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (searchable(input)) seeAllMail(input.trim());
        }}
      >
        <MailGlyph name="search" size={18} strokeWidth={2} className="search-field__icon" />
        <label htmlFor={inputId} className="sr-only">
          {t("search.label")}
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t("search.placeholder")}
        />
        <button type="button" className="search-field__cancel" onClick={onClose}>
          {t("search.cancel")}
        </button>
      </form>

      <div className="search-results" aria-live="polite" aria-busy={loading || undefined}>
        {!searchable(input) ? (
          recent.length > 0 ? (
            <section className="search-section" aria-labelledby="search-recent">
              <div className="search-section__head">
                <h2 id="search-recent" className="section-label search-section__title">
                  {t("search.recent")}
                </h2>
                <button
                  type="button"
                  className="search-section__action"
                  onClick={() => void clearRecent()}
                >
                  {t("search.clearRecent")}
                </button>
              </div>
              <ul className="search-list">
                {recent.map((r) => (
                  <li key={r} className="search-recent">
                    <button
                      type="button"
                      className="search-row"
                      onClick={() => {
                        setInput(r);
                        inputRef.current?.focus();
                      }}
                    >
                      <Icon name="clock" size={16} />
                      <span className="search-row__main">{r}</span>
                    </button>
                    <button
                      type="button"
                      className="search-recent__remove"
                      onClick={() => forgetSearch(r)}
                      aria-label={t("search.forget", { query: r })}
                    >
                      <MailGlyph name="close" size={14} strokeWidth={2.2} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p className="search-hint">{t("search.hint")}</p>
          )
        ) : null}

        {loading ? <p className="search-hint">{t("search.searching")}</p> : null}
        {nothing ? <p className="search-hint">{t("search.nothing", { query })}</p> : null}

        {mailHits.length > 0 ? (
          <section className="search-section" aria-labelledby="search-mail">
            <div className="search-section__head">
              <h2 id="search-mail" className="section-label search-section__title">
                {t("search.section.mail")}
              </h2>
              <button
                type="button"
                className="search-section__action"
                onClick={() => seeAllMail(query)}
              >
                {t("search.seeAllMail")}
              </button>
            </div>
            <ul className="search-list">
              {mailHits.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    className="search-row"
                    onClick={() => go(() => navigate({ name: "mail", id: m.id }))}
                  >
                    <MailGlyph name="inbox" size={16} />
                    <span className="search-row__main">
                      <span className="search-row__title">{m.subject || t("mail.noSubject")}</span>
                      <span className="search-row__meta">
                        {splitSender(senderLabel(m.from)).name}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {people.length > 0 ? (
          <section className="search-section" aria-labelledby="search-people">
            <h2 id="search-people" className="section-label search-section__title">
              {t("search.section.people")}
            </h2>
            <ul className="search-list">
              {people.map((p) => (
                <li key={p.address}>
                  <button
                    type="button"
                    className="search-row"
                    onClick={() => seeAllMail(p.address)}
                  >
                    <Icon name="people" size={16} />
                    <span className="search-row__main">
                      <span className="search-row__title">{p.name}</span>
                      <span className="search-row__meta">{p.address}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {eventHits.length > 0 ? (
          <section className="search-section" aria-labelledby="search-events">
            <h2 id="search-events" className="section-label search-section__title">
              {t("search.section.calendar")}
            </h2>
            <ul className="search-list">
              {eventHits.map((e) => {
                const start = new Date(e.startTime);
                // An all-day event's date is its UTC date (D1), never shifted by the zone.
                const allDayFirst = e.allDay ? allDayRange(e, deviceZone())?.first : undefined;
                const day = new Intl.DateTimeFormat(intlTag, {
                  month: "short",
                  day: "numeric",
                  weekday: "short",
                  ...(allDayFirst ? { timeZone: "UTC" } : {}),
                }).format(allDayFirst ? new Date(`${allDayFirst}T00:00:00Z`) : start);
                return (
                  <li key={e.id}>
                    <button
                      type="button"
                      className="search-row"
                      onClick={() => go(() => navigate({ name: "calendar", id: e.id }))}
                    >
                      <Icon name="calendar" size={16} />
                      <span className="search-row__main">
                        <span className="search-row__title">{e.title}</span>
                        <span className="search-row__meta">
                          {e.allDay ? day : `${day} ${formatClock(start, intlTag)}`}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {fileHits.length > 0 ? (
          <section className="search-section" aria-labelledby="search-files">
            <h2 id="search-files" className="section-label search-section__title">
              {t("search.section.files")}
            </h2>
            <ul className="search-list">
              {fileHits.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    className="search-row"
                    onClick={() => go(() => navigate({ name: "files", id: f.id }))}
                  >
                    <Icon name="files" size={16} />
                    <span className="search-row__main">
                      <span className="search-row__title">{f.name}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Sheet>
  );
}
