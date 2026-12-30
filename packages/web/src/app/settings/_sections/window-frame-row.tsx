"use client";

import { useEffect, useId, useState } from "react";
import { useToast } from "../../../components/toast";
import Switch from "../../../components/ui/switch";
import { useT } from "../../../lib/i18n";
import {
  OWN_TITLE_BAR_OFFERED,
  readOwnTitleBar,
  saveOwnTitleBar,
} from "../../../lib/native/window-frame";
import { captureClientError } from "../../../lib/sentry";

/**
 * Windows app only: Klorn's own title bar (search and notifications in it), or
 * the Windows one. The window is built with its frame, so a change shows after
 * Klorn starts again, and the row says so. Renders nothing where there is no
 * choice (a browser, Windows 10, an older app), while the bar is not offered
 * (OWN_TITLE_BAR_OFFERED), or when `hidden`, as in launch-at-login-row.tsx.
 */
export function WindowFrameRow({ hidden: hiddenHere = false }: { hidden?: boolean }) {
  const hidden = hiddenHere || !OWN_TITLE_BAR_OFFERED;
  const { t } = useT();
  const { toast } = useToast();
  const [own, setOwn] = useState<boolean | null>(null);
  const [shown, setShown] = useState(false);
  const [contrast, setContrast] = useState(false);
  const [saving, setSaving] = useState(false);
  const descId = useId();

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    // What this window has now: a choice that differs from it waits for a start.
    setShown(document.documentElement.dataset.winChrome === "custom");
    const query = window.matchMedia("(forced-colors: active)");
    const read = () => setContrast(query.matches);
    read();
    query.addEventListener("change", read);
    readOwnTitleBar()
      .then((value) => {
        if (!cancelled) setOwn(value);
      })
      .catch((err) => console.warn("[WINDOW-FRAME] could not read the title bar choice:", err));
    return () => {
      cancelled = true;
      query.removeEventListener("change", read);
    };
  }, [hidden]);

  if (hidden || own === null) return null;

  // The shell gives a contrast theme Windows' own bar, whatever is chosen (chrome.rs).
  const note =
    contrast && own
      ? "settings.windowFrame.contrast"
      : own !== shown
        ? "settings.windowFrame.restart"
        : null;

  const toggle = async (next: boolean) => {
    setSaving(true);
    try {
      await saveOwnTitleBar(next);
      setOwn(next);
    } catch (err) {
      console.error("[WINDOW-FRAME] toggle failed:", err);
      captureClientError(err, { context: "window-frame-row.toggle", next });
      toast(t("settings.toast.settingSaveFailed"), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-start justify-between gap-4 p-5">
      <div>
        <h3 className="font-medium">{t("settings.windowFrame.title")}</h3>
        <p id={descId} className="text-role-body text-ink-2">
          {t("settings.windowFrame.desc")}
        </p>
        <p role="status" className="text-role-body text-ink">
          {note ? t(note) : ""}
        </p>
      </div>
      <Switch
        checked={own}
        onChange={(next) => void toggle(next)}
        label={t("settings.windowFrame.title")}
        hideLabel
        describedBy={descId}
        disabled={saving}
        className="shrink-0"
      />
    </div>
  );
}
