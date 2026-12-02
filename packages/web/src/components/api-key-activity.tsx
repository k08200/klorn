/**
 * Agent activity for one read-write key (step A3) or connected app (step A7
 * PR 5): a disclosure button and the panel it opens. The panel loads its
 * activity route when it opens (nothing is fetched for a collapsed row) and
 * lists what an agent did through the key or app: when, what, and how it ended.
 * No animation: the panel appears and disappears, so reduced-motion needs no
 * special case. The opaque message id and every hash stay out of the UI.
 */

import type { ApiKeyActivityResponse, ApiKeyActivityWire } from "@klorn/contract";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import {
  formatActivityTime,
  KEY_ACTIVITY_LIMIT,
  type KeyedActivity,
  keyActivityRows,
  outcomeChipClasses,
  outcomeLabelKey,
  reasonLabelKey,
  toolLabelKey,
} from "../lib/api-key-ui";
import { useT } from "../lib/i18n";
import { captureClientError } from "../lib/sentry";
import { useDisplayTimeZone } from "../lib/use-time-zone";

const TOGGLE =
  "ease-strong inline-flex min-h-11 items-center gap-1.5 rounded-control px-2 text-role-caption font-medium text-ink-mid transition duration-150 hover:text-ink motion-reduce:transition-none focus-ring";
const RETRY =
  "ease-strong inline-flex min-h-11 items-center rounded-control border border-line bg-surface-panel/70 px-3 text-role-caption font-medium text-ink transition duration-150 hover:bg-surface-panel motion-reduce:transition-none focus-ring";
const STATUS_TEXT = "py-2 text-role-caption text-ink-mid";

interface ToggleProps {
  /** Names the key or app, for assistive technology. */
  label: string;
  open: boolean;
  panelId: string;
  onToggle: () => void;
}

export function AgentActivityToggle({ label, open, panelId, onToggle }: ToggleProps) {
  const { t } = useT();
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={panelId}
      aria-label={label}
      onClick={onToggle}
      className={TOGGLE}
    >
      <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      {t("settings.apiKeys.activity.toggle")}
    </button>
  );
}

type LoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; rows: KeyedActivity[] };

/** apiFetch throws `API <status>: <body>`; this is the repo's way to read a 404 off it. */
const isNotFound = (err: unknown) => err instanceof Error && err.message.startsWith("API 404");

/**
 * How long a new live region stays empty. A screen reader often does not read
 * out a region that arrives together with its text, only a change to one it
 * already knows. A short wait rather than the next render: when a click causes
 * an effect, React may run it before the browser has drawn the region.
 */
const LIVE_REGION_SETTLE_MS = 100;

/**
 * False when the component mounts, true once its live region has settled.
 * Everything the region says waits for it, the result too: a fast answer
 * would otherwise arrive together with the region.
 */
function useLiveRegionSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), LIVE_REGION_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return settled;
}

/**
 * Loads the activity at `path` on mount and again on `retry`. The request is
 * aborted on unmount, and an aborted request is neither an error state nor a
 * Sentry event. With `notFoundIsEmpty`, a 404 (write tools are switched off on
 * the server, so the route is dark) reads as "no activity", not as a failure.
 */
function useActivity(
  path: string,
  notFoundIsEmpty: boolean,
): { state: LoadState; retry: () => void } {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    apiFetch<ApiKeyActivityResponse>(path, { signal: controller.signal })
      .then((body) => {
        if (controller.signal.aborted) return;
        setState({ status: "ready", rows: keyActivityRows(body.activity) });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (notFoundIsEmpty && isNotFound(err)) {
          setState({ status: "ready", rows: [] });
          return;
        }
        captureClientError(err, { scope: "settings.api-keys-activity" });
        setState({ status: "error" });
      });
  }, [path, notFoundIsEmpty]);

  useEffect(() => {
    load();
    return () => inFlight.current?.abort();
  }, [load]);

  const retry = useCallback(() => {
    setState({ status: "loading" });
    load();
  }, [load]);

  return { state, retry };
}

function ActivityRow({
  row,
  formatter,
  deniedLabelKey,
}: {
  row: ApiKeyActivityWire;
  formatter: Intl.DateTimeFormat;
  deniedLabelKey: string | undefined;
}) {
  const { t } = useT();
  const denied = row.reason === "permission_denied" ? deniedLabelKey : undefined;
  const reasonKey = denied ?? reasonLabelKey(row.reason);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-role-caption">
      <time dateTime={row.createdAt} className="tabular-nums text-ink-mid">
        {formatActivityTime(row.createdAt, formatter)}
      </time>
      <span className="text-ink">{t(toolLabelKey(row.tool))}</span>
      <span
        className={`rounded-full px-2 py-0.5 text-role-caption font-medium ${outcomeChipClasses(row.outcome)}`}
      >
        {t(outcomeLabelKey(row.outcome))}
      </span>
      {reasonKey && <span className="text-ink-mid">{t(reasonKey)}</span>}
    </li>
  );
}

interface PanelProps {
  id: string;
  /** Names the key or app: several panels can be open at once. */
  label: string;
  /** The route that answers an ApiKeyActivityResponse. */
  path: string;
  /** Replaces the "not allowed for this key" text for anything that is not a key. */
  deniedLabelKey?: string;
  /** False where "no activity" must not be said on a guess. */
  notFoundIsEmpty?: boolean;
}

export function AgentActivityPanel({
  id,
  label,
  path,
  deniedLabelKey,
  notFoundIsEmpty = true,
}: PanelProps) {
  const { t, locale } = useT();
  const { state, retry } = useActivity(path, notFoundIsEmpty);
  const panel = useRef<HTMLDivElement>(null);
  const timeZone = useDisplayTimeZone();
  const formatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }),
    [locale, timeZone],
  );
  const rows = state.status === "ready" ? state.rows : [];
  const settled = useLiveRegionSettled();
  const retryFromPanel = () => {
    // The pressed button goes away while it loads: keep keyboard focus here.
    panel.current?.focus();
    retry();
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, and this is a list of results.
    <div
      id={id}
      ref={panel}
      role="group"
      tabIndex={-1}
      aria-label={label}
      className="w-full rounded-control border border-line bg-surface-raised px-3 py-1 focus-ring"
    >
      {/* One status region for the panel's whole life, so a screen reader hears
          "loading", then the result. Only short messages live in it: announcing
          a 50-row list would be noise, so loaded rows are a count. It is empty
          until it has settled, so what it says arrives as a change to it, and
          it has no aria-busy, which lets a screen reader hold back what it says. */}
      <div role="status">
        {settled && state.status === "loading" && (
          <p className={STATUS_TEXT}>{t("settings.apiKeys.activity.loading")}</p>
        )}
        {settled && state.status === "ready" && rows.length === 0 && (
          <p className={STATUS_TEXT}>{t("settings.apiKeys.activity.empty")}</p>
        )}
        {settled && rows.length > 0 && (
          <p className="sr-only">
            {t("settings.apiKeys.activity.loaded", { count: String(rows.length) })}
          </p>
        )}
      </div>
      {state.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 py-1">
          <p className="text-role-caption text-ink-mid">
            {t("settings.apiKeys.activity.loadFailed")}
          </p>
          <button type="button" onClick={retryFromPanel} className={RETRY}>
            {t("settings.apiKeys.activity.retry")}
          </button>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-line-soft">
          {rows.map(({ key, row }) => (
            <ActivityRow
              key={key}
              row={row}
              formatter={formatter}
              deniedLabelKey={deniedLabelKey}
            />
          ))}
        </ul>
      )}
      {rows.length >= KEY_ACTIVITY_LIMIT && (
        <p className={STATUS_TEXT}>
          {t("settings.apiKeys.activity.limitNote", { count: String(KEY_ACTIVITY_LIMIT) })}
        </p>
      )}
    </div>
  );
}
