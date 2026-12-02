"use client";

/**
 * Settings → Integrations → Connected apps (step A7 PR 5): the apps that can
 * read the user's mail through MCP OAuth, what each one did, and how to
 * disconnect it. Not shown while MCP OAuth is off on the server.
 *
 * It is how a user finds an app they did not mean to connect, so it never says
 * "none" on a guess: a list it cannot load is an error, and an app leaves the
 * list only after the server confirmed it is disconnected.
 */

import type { ConnectedAppWire } from "@klorn/contract";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AgentActivityPanel, AgentActivityToggle } from "../../../components/api-key-activity";
import { useConfirm } from "../../../components/confirm-dialog";
import { useToast } from "../../../components/toast";
import ErrorAlert from "../../../components/ui/error-alert";
import { FOCUSED_HEADING } from "../../../components/ui/focused-heading";
import { PendingButton } from "../../../components/ui/pending-button";
import { apiFetch } from "../../../lib/api";
import { permissionChipClasses, permissionLabelKey } from "../../../lib/api-key-ui";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import {
  appActivityPath,
  appPath,
  CONNECTED_APPS_PATH,
  type ConnectedAppsView,
  isConnectedAppsOff,
  parseConnectedApps,
  withoutApp,
} from "./connected-apps-model";
import { PANEL, SECTION_TITLE } from "./shared";

const TITLE_ID = "connected-apps-title";

/** The list, or why there is none: MCP OAuth is off, or it could not be read. Never throws. */
async function readApps(): Promise<ConnectedAppsView | "off" | "failed"> {
  try {
    const parsed = parseConnectedApps(await apiFetch<unknown>(CONNECTED_APPS_PATH));
    if (!parsed) throw new Error("unreadable connected-apps answer");
    return parsed;
  } catch (err) {
    if (isConnectedAppsOff(err)) return "off";
    captureClientError(err, { scope: "settings.connected-apps.load" });
    return "failed";
  }
}

/** The connected apps, and disconnecting one. */
function useConnectedApps() {
  const { t } = useT();
  const { toast } = useToast();
  const [view, setView] = useState<ConnectedAppsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  /** The app being disconnected: one at a time. */
  const [busy, setBusy] = useState<string | null>(null);
  /** Goes up in the same render that drops a disconnected app's row. */
  const [removals, setRemovals] = useState(0);
  /** The same lock, closed at once: a second click can come before the render. */
  const disconnecting = useRef(false);
  /** Only the newest read may land, so a slow old one cannot bring an app back. */
  const latestRead = useRef(0);

  const load = useCallback(async () => {
    latestRead.current += 1;
    const read = latestRead.current;
    const answer = await readApps();
    if (read !== latestRead.current) return;
    setRetrying(false);
    setFailed(answer === "failed");
    if (answer !== "failed") setView(answer === "off" ? null : answer);
  }, []);

  useEffect(() => {
    void load();
    return () => {
      latestRead.current += 1;
    };
  }, [load]);

  /** `date`: when it was connected, as its row says, to tell it from another connection of the same app. */
  const disconnect = async (app: ConnectedAppWire, date: string): Promise<void> => {
    if (disconnecting.current) return;
    disconnecting.current = true;
    setBusy(app.id);
    try {
      await apiFetch(appPath(app.id), { method: "DELETE" });
      // Never keep showing it, even if the next read fails.
      setView((current) => (current ? withoutApp(current, app.id) : current));
      setRemovals((count) => count + 1);
      toast(t("settings.connectedApps.disconnected", { name: app.name, date }), "success");
      void load();
    } catch (err) {
      captureClientError(err, { scope: "settings.connected-apps.disconnect" });
      toast(t("settings.connectedApps.error.disconnect", { name: app.name, date }), "error");
    } finally {
      disconnecting.current = false;
      setBusy(null);
    }
  };

  const retry = () => {
    setRetrying(true);
    void load();
  };

  return { view, failed, retrying, busy, removals, retry, disconnect };
}

interface RowProps {
  app: ConnectedAppWire;
  showActivity: boolean;
  busy: string | null;
  onDisconnect: (connected: string) => void;
}

function ConnectedAppRow({ app, showActivity, busy, onDisconnect }: RowProps) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const when = (iso: string, timeStyle: "short" | "medium") =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle, timeZone }).format(
      new Date(iso),
    );
  // To the second: it can be all that tells two connections of one app apart.
  const connected = when(app.connectedAt, "medium");
  const canWrite = app.permission === "read_write";
  const hasActivity = showActivity && canWrite;
  const activityLabel = t("settings.connectedApps.activityFor", {
    name: app.name,
    date: connected,
  });

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
      <div className="min-w-40 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="break-words text-role-body text-ink">{app.name}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-role-caption font-medium ${permissionChipClasses(app.permission)}`}
          >
            {t(permissionLabelKey(app.permission))}
          </span>
        </span>
        <span className="block text-role-caption text-ink-mid">
          {t("settings.connectedApps.connected", { date: connected })}
        </span>
        <span className="block text-role-caption text-ink-mid">
          {app.lastUsedAt
            ? t("settings.connectedApps.lastUsed", { date: when(app.lastUsedAt, "short") })
            : t("settings.connectedApps.neverUsed")}
        </span>
        {canWrite && (
          <span className="block text-role-caption text-ink-mid">
            {t("settings.connectedApps.canWrite")}
          </span>
        )}
      </div>
      {hasActivity && (
        <AgentActivityToggle
          label={activityLabel}
          open={open}
          panelId={panelId}
          onToggle={() => setOpen((current) => !current)}
        />
      )}
      <PendingButton
        variant="secondary"
        pending={busy === app.id}
        unavailable={busy !== null}
        aria-label={t("settings.connectedApps.disconnectFor", { name: app.name, date: connected })}
        onClick={(event) => {
          // Safari gives a clicked button no focus, and the dialog gives focus
          // back to whatever had it.
          event.currentTarget.focus();
          onDisconnect(connected);
        }}
      >
        {t("settings.disconnect")}
      </PendingButton>
      {open && hasActivity && (
        <AgentActivityPanel
          id={panelId}
          label={activityLabel}
          path={appActivityPath(app.id)}
          deniedLabelKey="settings.connectedApps.notAllowed"
          notFoundIsEmpty={false}
        />
      )}
    </li>
  );
}

export function ConnectedAppsPanel() {
  const { t } = useT();
  const { confirm } = useConfirm();
  const { view, failed, retrying, busy, removals, retry, disconnect } = useConnectedApps();
  const title = useRef<HTMLHeadingElement>(null);

  // The disconnected row took its focused button with it, which leaves focus on
  // <body>, or on the page's <main> in Safari, which gives a clicked button no
  // focus. Both contain the heading. A dialog or field someone has moved on to
  // does not, so focus stays there.
  useEffect(() => {
    if (removals === 0 || !title.current) return;
    if (document.activeElement?.contains(title.current)) title.current.focus();
  }, [removals]);

  // Off on the server, or not known yet.
  if (!view && !failed) return null;

  const askToDisconnect = async (app: ConnectedAppWire, connected: string) => {
    const confirmed = await confirm({
      title: t("settings.connectedApps.confirm.title", { name: app.name }),
      message: t("settings.connectedApps.confirm.message", { date: connected }),
      confirmLabel: t("settings.disconnect"),
      danger: true,
    });
    if (confirmed) await disconnect(app, connected);
  };

  const retryFromTitle = () => {
    // The alert goes away while it loads, its focused button with it. It comes
    // back, and is announced again, if loading fails again.
    title.current?.focus();
    retry();
  };

  return (
    <section aria-labelledby={TITLE_ID} className="mb-8">
      <h2 id={TITLE_ID} ref={title} tabIndex={-1} className={`${SECTION_TITLE} ${FOCUSED_HEADING}`}>
        {t("settings.connectedApps.title")}
      </h2>
      <div className={`${PANEL} space-y-4 p-5`}>
        <p className="text-role-body text-ink-mid">{t("settings.connectedApps.intro")}</p>
        <p role="status" className={retrying ? "text-role-body text-ink-mid" : "sr-only"}>
          {retrying ? t("common.loading") : ""}
        </p>
        {failed && !retrying && (
          // With a list already on screen, only the read after a disconnect can
          // have failed. It must not sound as if the disconnect failed.
          <ErrorAlert
            title={t(
              view
                ? "settings.connectedApps.error.refreshTitle"
                : "settings.connectedApps.error.loadTitle",
            )}
            onRetry={retryFromTitle}
          >
            {t(view ? "settings.connectedApps.error.refresh" : "settings.connectedApps.error.load")}
          </ErrorAlert>
        )}
        {view && view.apps.length === 0 && !failed && (
          <p className="text-role-body text-ink-mid">{t("settings.connectedApps.empty")}</p>
        )}
        {view && view.apps.length > 0 && (
          <ul
            // biome-ignore lint/a11y/noRedundantRoles: Safari drops the list role of an unstyled list.
            role="list"
            className="divide-y divide-line-soft rounded-control border border-line-soft bg-surface-raised/70"
          >
            {view.apps.map((app) => (
              <ConnectedAppRow
                key={app.id}
                app={app}
                showActivity={view.showActivity}
                busy={busy}
                onDisconnect={(connected) => void askToDisconnect(app, connected)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
