"use client";

import type { NeedsYouItem } from "@klorn/contract";
import Link from "next/link";
import { TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { NEEDS_YOU_ACTION_KEY } from "../../lib/shell-v3";
import { useNeedsYou } from "../shell-v3/use-needs-you";

/**
 * The bell's "For you" tab (shell-ia.md §8.1): the same set as Today's Needs
 * you, from the same endpoint and cache — the badge's only source. Reading a
 * row does not clear it; handling it does (so there is no "Clear" here). A
 * send is never approved from the bell: an approval's action is Review, which
 * opens the draft (deterministic floor).
 */
export function NeedsYouList({
  enabled,
  onNavigate,
}: {
  enabled: boolean;
  /** A row or link was followed: close the panel. */
  onNavigate: () => void;
}) {
  const { t } = useT();
  const query = useNeedsYou(enabled);

  if (query.isPending) {
    return (
      <p className="border-t border-line py-8 text-center text-role-body text-ink-dim">
        {t("common.loading")}
      </p>
    );
  }
  if (query.isError || !query.data) {
    return (
      <p
        role="alert"
        className="border-t border-line px-4 py-8 text-center text-role-body text-state-danger-ink"
      >
        {t("shellV3.bell.loadError")}
      </p>
    );
  }
  const { items, incomplete } = query.data;
  return (
    <div className="border-t border-line">
      {incomplete.length > 0 && (
        <p className="px-4 pt-3 text-role-caption text-ink-muted">{t("shellV3.bell.incomplete")}</p>
      )}
      {items.length === 0 ? (
        <p className="py-8 text-center text-role-body text-ink-dim">
          {t("shellV3.bell.forYouEmpty")}
        </p>
      ) : (
        <ul>
          {items.map((item) => (
            <NeedsYouRow key={item.id} item={item} onNavigate={onNavigate} />
          ))}
        </ul>
      )}
      <div className="border-t border-line px-4 py-2">
        <Link
          href={TODAY_HOME}
          onClick={onNavigate}
          className="focus-ring inline-flex min-h-9 items-center rounded-chip text-role-meta font-medium text-accent-deep hover:underline pointer-coarse:min-h-11"
        >
          {t("shellV3.bell.openToday")}
        </Link>
      </div>
    </div>
  );
}

function NeedsYouRow({ item, onNavigate }: { item: NeedsYouItem; onNavigate: () => void }) {
  const { t } = useT();
  const action = t(NEEDS_YOU_ACTION_KEY[item.primaryAction]);
  return (
    <li>
      <Link
        href={item.href}
        data-nc-row=""
        onClick={onNavigate}
        aria-label={`${item.title} · ${item.why} · ${action}`}
        className="focus-ring flex min-h-14 items-start gap-3 px-4 py-2.5 hover:bg-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-role-body font-medium text-ink">{item.title}</span>
          <span className="block truncate text-role-meta text-ink-mid">
            {item.overdue && (
              <span className="font-medium text-state-danger-ink">
                {t("shellV3.needsYou.overdue")} ·{" "}
              </span>
            )}
            {item.why}
          </span>
          {item.inboxLabel && (
            <span className="block truncate text-role-caption text-ink-muted">
              {item.inboxLabel}
            </span>
          )}
        </span>
        <span
          aria-hidden="true"
          className="shrink-0 self-center rounded-chip border border-line px-2 py-0.5 text-role-caption text-ink-mid"
        >
          {action}
        </span>
      </Link>
    </li>
  );
}
