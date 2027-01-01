"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { Icon, Icons } from "../../../components/icons";
import Button from "../../../components/ui/button";
import { useT } from "../../../lib/i18n";
import {
  matchSettingsSections,
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  SETTINGS_V3_GROUPS,
  type SettingsSectionId,
  sectionLabelKey,
  settingsSectionHref,
  settingsSectionsFor,
} from "../sections";

const LIST_ID = "settings-section-list";

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 transition-transform duration-120 ease-fluid motion-reduce:transition-none ${
        open ? "rotate-180" : ""
      }`}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/**
 * Settings section nav. From 768px it is a left column that is always open;
 * below that it collapses to a full-width picker showing the current section,
 * which expands to the same list of links.
 *
 * SHELL_V3 (`v3`): the sections are grouped (You · Mail & AI · Workspace,
 * shell-ia.md §6.1) and a search field above them narrows the list to the
 * sections whose name or contents match.
 *
 * `pages`: on a phone the list is a page of its own at `/settings`, in paper
 * cards, and every other page has a link back to it in place of the picker.
 */
export function SettingsNav({
  pathname,
  showTeam,
  v3 = false,
  pages = false,
}: {
  pathname: string;
  showTeam: boolean;
  v3?: boolean;
  pages?: boolean;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchId = useId();

  const offered = settingsSectionsFor(v3).filter((id) => id !== "team" || showTeam);
  const matching = new Set(
    v3
      ? matchSettingsSections(
          query,
          offered.map((id) => ({
            id,
            label: t(sectionLabelKey(id)),
            keywords: t(`settings.search.keywords.${id}`),
          })),
        )
      : offered,
  );
  const current = offered.find((id) => settingsSectionHref(id) === pathname);
  const currentLabel = current ? t(sectionLabelKey(current)) : t("settings.title");

  const list = pages && pathname === SETTINGS_INDEX;

  const link = (id: SettingsSectionId) => {
    const href = settingsSectionHref(id);
    const active = href === pathname;
    return (
      <li key={id}>
        <Link
          href={href}
          aria-current={active ? "page" : undefined}
          onClick={() => setOpen(false)}
          className={`focus-ring flex min-h-11 items-center rounded-control px-3 text-role-label transition-colors duration-120 ease-fluid ${
            active
              ? "bg-selected font-medium text-accent-deep"
              : "text-ink-2 hover:bg-hover hover:text-ink"
          } ${list ? "max-md:min-h-13 max-md:justify-between max-md:rounded-none max-md:px-4 max-md:text-role-body max-md:text-ink" : ""}`}
        >
          {t(sectionLabelKey(id))}
          {list && <Icon icon={Icons.disclosure} size={16} className="text-ink-3 md:hidden" />}
        </Link>
      </li>
    );
  };

  return (
    <nav
      aria-label={t("settings.nav.label")}
      data-settings-nav=""
      className={`mb-6 md:sticky md:top-6 md:mb-0 ${pages ? "md:w-60" : "md:w-56"} md:shrink-0 md:self-start`}
    >
      {list ? (
        <h1 className="mb-2 px-1 text-role-head text-ink">{t("settings.title")}</h1>
      ) : (
        <p className="mb-2 hidden px-3 text-role-head text-ink md:block">{t("settings.title")}</p>
      )}
      {pages && !list && (
        <Link
          href={SETTINGS_INDEX}
          className="focus-ring -ml-1 inline-flex min-h-11 items-center gap-1 rounded-control pr-3 text-role-label text-accent-deep md:hidden"
        >
          <Icon icon={Icons.back} size={20} />
          {t("settings.title")}
        </Link>
      )}
      {!pages && (
        <Button
          variant="secondary"
          aria-expanded={open}
          aria-controls={LIST_ID}
          onClick={() => setOpen((value) => !value)}
          className="w-full md:hidden"
        >
          <span className="min-w-0 flex-1 truncate text-left">
            <span className="sr-only">{t("settings.nav.label")}: </span>
            {currentLabel}
          </span>
          <Chevron open={open} />
        </Button>
      )}
      <div id={LIST_ID} className={`${list || open ? "mt-2" : "hidden"} md:mt-0 md:block`}>
        {v3 ? (
          <>
            <search className="mb-3 block">
              <label htmlFor={searchId} className="sr-only">
                {t("settings.search.label")}
              </label>
              <input
                id={searchId}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("settings.search.placeholder")}
                autoComplete="off"
                className="focus-ring min-h-11 w-full rounded-control border border-hairline-control bg-surface-panel px-3 text-role-body text-ink placeholder-ink-3"
              />
            </search>
            {matching.size === 0 && (
              <p role="status" className="px-3 text-role-caption text-ink-2">
                {t("settings.search.none")}
              </p>
            )}
            {SETTINGS_V3_GROUPS.map((group) => {
              const ids = group.sections.filter((id) => offered.includes(id) && matching.has(id));
              if (ids.length === 0) return null;
              const headingId = `settings-group-${group.id}`;
              return (
                <div key={group.id} className="mb-3 last:mb-0">
                  <p
                    id={headingId}
                    className="px-3 pb-1 pt-2 text-role-caption font-semibold uppercase tracking-wider text-ink-3 [:lang(ko)_&]:tracking-wide"
                  >
                    {t(group.labelKey)}
                  </p>
                  <ul
                    aria-labelledby={headingId}
                    className={
                      list
                        ? "max-md:divide-y max-md:divide-hairline max-md:overflow-hidden max-md:rounded-[20px] max-md:border max-md:border-hairline max-md:bg-surface-panel md:space-y-1"
                        : "space-y-1"
                    }
                  >
                    {ids.map(link)}
                  </ul>
                </div>
              );
            })}
          </>
        ) : (
          <ul className="space-y-1">
            {SETTINGS_SECTIONS.filter((section) => offered.includes(section.id)).map((section) =>
              link(section.id),
            )}
          </ul>
        )}
      </div>
    </nav>
  );
}
