"use client";

import { useEffect, useId, useState } from "react";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { captureClientError } from "../lib/sentry";
import {
  AUTO_TIME_ZONE,
  addDismissedZone,
  parseDismissedZones,
  TRAVEL_PROMPT_DISMISSED_KEY,
  timeZonePreferenceBody,
  travelPromptDecision,
  zonePlaceName,
} from "../lib/time-zone";
import { COMMON_TIME_ZONES, utcOffsetLabel } from "../lib/time-zone-options";
import { useDeviceTimeZone } from "../lib/time-zone-sync";
import Button from "./ui/button";

function readDismissed(): string[] {
  try {
    return parseDismissedZones(localStorage.getItem(TRAVEL_PROMPT_DISMISSED_KEY));
  } catch {
    // Storage blocked (private mode): nothing was kept, so the card may show.
    return [];
  }
}

/** The /me flag; older APIs and the web User type do not carry it yet. */
function flagOn(user: unknown): boolean {
  return (user as { timeZoneTravelPrompt?: boolean } | null)?.timeZoneTravelPrompt === true;
}

/**
 * "Your device is on Los Angeles time. Use it?" — shown when the account is
 * pinned to a zone (MANUAL) and this device reports another one, behind
 * TIME_ZONE_TRAVEL_PROMPT. Use switches the account to Automatic (the device's
 * own, location-based zone — D7: no geolocation, no IP lookup); Keep is
 * remembered per device zone on this device, so the card returns only when
 * the device moves again.
 *
 * Inline at the top of the page, in the document flow, so it never covers
 * content. Not a dialog: nothing is blocked while it shows.
 */
export default function TimeZonePrompt() {
  const { t } = useT();
  const { user, applyTimeZone } = useAuth();
  const deviceZone = useDeviceTimeZone();
  const titleId = useId();
  // Null until mounted: storage is read on the client only (no hydration drift).
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => setDismissed(readDismissed()), []);

  if (dismissed === null) return null;
  const decision = travelPromptDecision({
    enabled: flagOn(user),
    mode: user?.timezoneMode,
    savedZone: user?.timezone,
    deviceZone,
    dismissedZones: dismissed,
  });
  if (!decision.show) return null;

  const labelFor = (zone: string) => {
    const key = COMMON_TIME_ZONES.find((entry) => entry.zone === zone)?.labelKey;
    return key ? t(key) : null;
  };
  const device = zonePlaceName(decision.deviceZone, labelFor(decision.deviceZone));
  const saved = zonePlaceName(decision.savedZone, labelFor(decision.savedZone));

  const handOffFocus = () => document.getElementById("main")?.focus();

  const keep = () => {
    const next = addDismissedZone(dismissed, decision.deviceZone);
    setDismissed(next);
    try {
      localStorage.setItem(TRAVEL_PROMPT_DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the card simply returns on the next visit.
    }
    handOffFocus();
  };

  const useDevice = async () => {
    const body = timeZonePreferenceBody(AUTO_TIME_ZONE, decision.deviceZone);
    if (!body) return;
    setSaving(true);
    setFailed(false);
    try {
      await apiFetch("/api/automations", { method: "PATCH", body: JSON.stringify(body) });
      // Mirror into the signed-in user: every rendered time switches now and
      // the card unmounts (the account is no longer MANUAL).
      applyTimeZone(body.timezone ?? decision.deviceZone, body.timezoneMode);
      handOffFocus();
    } catch (err) {
      captureClientError(err, { scope: "timezone.travel-prompt" });
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby={titleId}
      data-testid="time-zone-prompt"
      className="mx-4 mt-3 rounded-card border border-hairline bg-surface-panel p-4"
    >
      {/* Not a heading: the card renders above the page's own h1. */}
      <p id={titleId} className="text-role-label text-ink">
        {t("settings.tz.travel.title", {
          zone: device,
          offset: utcOffsetLabel(decision.deviceZone),
        })}
      </p>
      <p className="mt-0.5 text-role-caption text-ink-2">
        {t("settings.tz.travel.body", {
          zone: saved,
          offset: utcOffsetLabel(decision.savedZone),
        })}
      </p>
      {failed && (
        <p role="alert" className="mt-2 text-role-caption text-state-danger-ink">
          {t("settings.tz.travel.failed")}
        </p>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="lg" onClick={keep} disabled={saving}>
          {t("settings.tz.travel.keep", { zone: saved })}
        </Button>
        <Button variant="primary" size="lg" onClick={useDevice} loading={saving}>
          {t("settings.tz.travel.use")}
        </Button>
      </div>
    </section>
  );
}
