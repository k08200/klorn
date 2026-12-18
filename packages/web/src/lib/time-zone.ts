/**
 * Which IANA zone the web app renders times in. Pure (no React) so it is
 * unit-tested from the api package; the hook lives in use-time-zone.ts.
 *
 * Order: a zone the user pinned in Settings (MANUAL) > the device zone >
 * the zone last synced to the account > UTC as the very last resort. With no
 * saved choice (AUTO, also an older API that sends no mode) the device zone
 * wins, so a traveller's times follow the laptop's clock.
 */

export type TimeZoneMode = "AUTO" | "MANUAL";

/** The Settings picker's "Automatic (device)" value. Never sent as a zone. */
export const AUTO_TIME_ZONE = "auto";

export const LAST_RESORT_TIME_ZONE = "UTC";

/** IANA names are `/`-joined segments, never a bare offset like "+09:00". */
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

/**
 * Zone names an unconfigured or headless browser reports. Rendering in them is
 * honest (it is what the device says), but persisting one would overwrite a
 * real zone the account already holds, and the server schedules briefings and
 * quiet hours from it.
 */
const UTC_ALIASES = new Set(["UTC", "Etc/UTC", "Etc/GMT", "GMT", "Etc/Universal", "Etc/Zulu"]);

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !IANA_SHAPE.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The browser's zone, or null when it cannot be read. */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

export interface TimeZoneInputs {
  /** From /api/auth/me; undefined on an older API reads as AUTO. */
  mode?: TimeZoneMode | null;
  /** The account's stored zone (AutomationConfig.timezone). */
  savedZone?: string | null;
  deviceZone?: string | null;
}

export function resolveDisplayTimeZone({ mode, savedZone, deviceZone }: TimeZoneInputs): string {
  if (mode === "MANUAL" && isValidTimeZone(savedZone)) return savedZone;
  if (isValidTimeZone(deviceZone)) return deviceZone;
  if (isValidTimeZone(savedZone)) return savedZone;
  return LAST_RESORT_TIME_ZONE;
}

/**
 * The zone to write to the account so server-side features (briefings, quiet
 * hours, meeting alerts, digests) use the device zone too — or null when
 * nothing should be written: a manual choice, an already-matching account, an
 * unreadable device zone, or a UTC alias (see UTC_ALIASES).
 */
export function autoSyncTarget({ mode, savedZone, deviceZone }: TimeZoneInputs): string | null {
  if (mode === "MANUAL") return null;
  if (!isValidTimeZone(deviceZone) || UTC_ALIASES.has(deviceZone)) return null;
  return deviceZone === savedZone ? null : deviceZone;
}

export interface TimeZonePreferenceBody {
  timezoneMode: TimeZoneMode;
  timezone?: string;
}

/**
 * PATCH /api/automations body for the Settings choice. Automatic carries the
 * device zone when it is worth persisting, so server-side schedules switch
 * immediately; null when a manual selection is not a real zone.
 */
export function timeZonePreferenceBody(
  selection: string,
  deviceZone: string | null,
): TimeZonePreferenceBody | null {
  if (selection === AUTO_TIME_ZONE) {
    return isValidTimeZone(deviceZone) && !UTC_ALIASES.has(deviceZone)
      ? { timezoneMode: "AUTO", timezone: deviceZone }
      : { timezoneMode: "AUTO" };
  }
  return isValidTimeZone(selection) ? { timezoneMode: "MANUAL", timezone: selection } : null;
}

/**
 * TIME_ZONE_TRAVEL_PROMPT (calendar/chat accuracy plan, R13 under D7): an
 * account pinned to a zone (MANUAL) never follows travel, so when the device
 * reports another zone the app offers to switch to Automatic. "Where I am" is
 * the device's zone — the OS sets it from location — never browser
 * geolocation or an IP lookup.
 */
export interface TravelPromptInputs extends TimeZoneInputs {
  /** The server's /me flag (TIME_ZONE_TRAVEL_PROMPT, cohort-aware). */
  enabled: boolean;
  /** Device zones the user already answered "Keep" for, on this device. */
  dismissedZones?: readonly string[];
  /** Clock for the offset comparison; tests pin it. */
  now?: Date;
}

export type TravelPromptDecision =
  | { show: false }
  | { show: true; deviceZone: string; savedZone: string };

/** localStorage key holding the device zones a "Keep" answer was given for. */
export const TRAVEL_PROMPT_DISMISSED_KEY = "klorn-tz-travel-dismissed";

/** Minutes `zone` is ahead of UTC at `at`, or null for an unusable zone. */
function zoneOffsetMinutes(zone: string, at: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    const minute = Math.floor(at.getTime() / 60_000) * 60_000;
    return Math.round((wall - minute) / 60_000);
  } catch {
    return null;
  }
}

/**
 * Whether to offer "Use device time zone": the flag is on, the account pinned
 * a real zone, the device reports a real zone (not a headless UTC alias) that
 * shows a different clock right now, and the user has not already said Keep
 * for this device zone. Two names for the same clock (Berlin vs Paris)
 * do not prompt — nothing on screen would change.
 */
export function travelPromptDecision({
  enabled,
  mode,
  savedZone,
  deviceZone,
  dismissedZones = [],
  now = new Date(),
}: TravelPromptInputs): TravelPromptDecision {
  if (!enabled || mode !== "MANUAL") return { show: false };
  if (!isValidTimeZone(savedZone) || !isValidTimeZone(deviceZone)) return { show: false };
  if (UTC_ALIASES.has(deviceZone) || deviceZone === savedZone) return { show: false };
  if (dismissedZones.includes(deviceZone)) return { show: false };
  const deviceOffset = zoneOffsetMinutes(deviceZone, now);
  if (deviceOffset === null || deviceOffset === zoneOffsetMinutes(savedZone, now)) {
    return { show: false };
  }
  return { show: true, deviceZone, savedZone };
}

/** The stored "Keep" answers; junk or blocked storage reads as none. */
export function parseDismissedZones(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((z): z is string => isValidTimeZone(z)) : [];
  } catch {
    return [];
  }
}

/** The list after a "Keep" for `deviceZone`: deduplicated, newest last, capped. */
export function addDismissedZone(existing: readonly string[], deviceZone: string): string[] {
  return [...existing.filter((z) => z !== deviceZone), deviceZone].slice(-20);
}

/**
 * The short place name for a zone: the city of a "Korea — Seoul" style
 * label when one exists, else the zone's last segment ("Los Angeles").
 */
export function zonePlaceName(zone: string, label?: string | null): string {
  if (label) {
    const dash = label.lastIndexOf(" — ");
    return dash >= 0 ? label.slice(dash + 3) : label;
  }
  const last = zone.split("/").pop() ?? zone;
  return last.replace(/_/g, " ");
}
