"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { openExternal, shellKind, tauriInvoke } from "../lib/native/shell";
import {
  FEED_PATH,
  laterMark,
  parseFeed,
  updateOffer,
  type WindowsRelease,
} from "../lib/native/windows-update";
import Button from "./ui/button";

const LATER_KEY = "klorn.windowsUpdate.later";
/** The version whose installer was opened: kept, and once more for this run of the app only. */
const OPENED_KEY = "klorn.windowsUpdate.opened";
/** The app stays open for days in the tray. */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

function readLater(): string | null {
  try {
    return localStorage.getItem(LATER_KEY);
  } catch {
    return null;
  }
}

type LineState = "ready" | "opened" | "failed" | "unfinished";

/**
 * An older app that was started again after its installer was opened did not
 * get the update: the installer may have ended without a word, so say it here.
 */
function stateFor(version: string): LineState {
  try {
    if (sessionStorage.getItem(OPENED_KEY) === version) return "opened";
    if (localStorage.getItem(OPENED_KEY) === version) return "unfinished";
  } catch {
    // Storage unavailable: the plain offer.
  }
  return "ready";
}

function rememberOpened(version: string): void {
  try {
    sessionStorage.setItem(OPENED_KEY, version);
    localStorage.setItem(OPENED_KEY, version);
  } catch {
    // Storage unavailable: the next start shows the plain offer.
  }
}

/** The installed version: the bridge names it from 0.4.0 on, Tauri itself before that. */
async function installedVersion(): Promise<unknown> {
  const shell = (globalThis as { __klornShell?: { version?: unknown; role?: unknown } })
    .__klornShell;
  // Quick Ask and the pop-out readers load the same app; the main window tells.
  if (shell?.role !== undefined && shell.role !== "main") return null;
  return shell?.version ?? (await tauriInvoke("plugin:app|version"));
}

async function readOffer(): Promise<WindowsRelease | null> {
  const response = await fetch(FEED_PATH, { cache: "no-store" });
  if (!response.ok) return null;
  const feed = parseFeed(await response.json());
  if (!feed) return null;
  return updateOffer({
    installed: await installedVersion(),
    feed,
    later: readLater(),
    now: new Date(),
  });
}

const OFFER_EVENT = "klorn:windows-update";

/**
 * Asked for by hand: an offer put off with Later shows again. True when the
 * installed Windows app is older than the release on offer.
 */
export async function askWindowsUpdate(): Promise<boolean> {
  if (shellKind() !== "tauri") return false;
  try {
    localStorage.removeItem(LATER_KEY);
  } catch {
    // Storage unavailable: nothing was put off.
  }
  if (!(await readOffer())) return false;
  window.dispatchEvent(new Event(OFFER_EVENT));
  return true;
}

/**
 * One quiet line over the page when the installed Windows app is older than the
 * release on offer. Update opens the installer in the browser; the person runs
 * it. Renders nothing anywhere else, and nothing when the check fails.
 */
export default function WindowsUpdateLine() {
  const { t } = useT();
  const [offer, setOffer] = useState<WindowsRelease | null>(null);
  const [state, setState] = useState<LineState>("ready");

  const check = useCallback(async () => {
    try {
      const next = await readOffer();
      if (next) setState(stateFor(next.version));
      setOffer(next);
    } catch (err) {
      // No network, or an answer that is not JSON: no offer, as before.
      console.warn("[WINDOWS-UPDATE] check failed:", err);
    }
  }, []);

  useEffect(() => {
    if (shellKind() !== "tauri") return;
    void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    const onAsked = () => void check();
    window.addEventListener(OFFER_EVENT, onAsked);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(OFFER_EVENT, onAsked);
    };
  }, [check]);

  if (!offer) return null;

  const update = async () => {
    try {
      await openExternal(offer.url);
      rememberOpened(offer.version);
      setState("opened");
    } catch (err) {
      console.error("[WINDOWS-UPDATE] could not open the installer:", err);
      setState("failed");
    }
  };
  const later = () => {
    try {
      localStorage.setItem(LATER_KEY, laterMark(offer.version, new Date()));
    } catch {
      // Storage unavailable: hidden until Klorn opens again.
    }
    setOffer(null);
  };

  return (
    <section
      aria-label={t("windowsUpdate.label")}
      data-testid="windows-update-line"
      className="relative z-10 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-hairline bg-surface-panel px-4 py-1.5"
    >
      <p className="min-w-60 flex-1 text-role-meta text-ink-2" role="status">
        <span className="font-semibold text-ink">
          {t(state === "unfinished" ? "windowsUpdate.unfinished" : "windowsUpdate.ready", {
            version: offer.version,
          })}
        </span>{" "}
        {t(`windowsUpdate.${state}.body`)}
      </p>
      <div className="flex items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => void update()}>
          {t(state === "unfinished" ? "windowsUpdate.again" : "windowsUpdate.action")}
        </Button>
        <Button variant="ghost" size="sm" onClick={later}>
          {t("windowsUpdate.later")}
        </Button>
      </div>
    </section>
  );
}
