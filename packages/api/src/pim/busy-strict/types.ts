/**
 * Shared shapes for the strict busy read (unattended-appointments plan, rule 5).
 *
 * The read is all or nothing: either every calendar the user has was read in
 * full, or the answer is "could not read" with the first reason found. There is
 * no partial success, so a caller can never book over a calendar it skipped.
 *
 * Calendar IDs are often the user's email address. `read` is for the server's
 * own audit and tests: never put it in a model prompt or a reply.
 */

export interface BusyWindow {
  timeMin: Date;
  timeMax: Date;
}

/** Where a busy interval came from: "google:primary", "google:<linkedId>", "outlook:<linkedId>", "local". */
export type BusySource = string;

export interface StrictBusyInterval {
  start: Date;
  end: Date;
  source: BusySource;
}

/** How one calendar was read. */
export interface ReadCalendar {
  source: BusySource;
  calendarId: string;
  via: "freebusy" | "events" | "rows";
}

/**
 * An event to leave out of the busy time, by its ID only (Klorn's own held
 * time, later). An event at the same time with another ID stays busy.
 */
export interface ExcludedEvent {
  source: BusySource;
  calendarId: string;
  eventId: string;
}

export type StrictReadFailure =
  | "bad-window"
  | "no-calendars"
  | "not-connected"
  | "needs-reconnect"
  | "unsupported"
  | "auth"
  | "forbidden"
  | "timeout"
  | "incomplete"
  | "too-large"
  | "error";

export type StrictBusyResult =
  | { ok: true; busy: StrictBusyInterval[]; read: ReadCalendar[] }
  | { ok: false; source: BusySource; reason: StrictReadFailure };

export function unreadable(source: BusySource, reason: StrictReadFailure): StrictBusyResult {
  return { ok: false, source, reason };
}

/** Thrown inside a reader to stop it with a named reason; never leaves the module. */
export class StrictReadError extends Error {
  constructor(readonly reason: StrictReadFailure) {
    super(reason);
    this.name = "StrictReadError";
  }
}

/**
 * Name why a provider call failed. The HTTP status decides when there is one;
 * the message is read only when there isn't. A 403 is its own reason (a rate
 * limit, which Google also sends as a 403, is a plain error; Graph throttles
 * with a 429) and is never answered by reading fewer calendars.
 */
export function failureReason(err: unknown): StrictReadFailure {
  if (err instanceof StrictReadError) return err.reason;
  // Called inside catch blocks: an error of an odd shape must still give a
  // reason (the read is then unreadable), never throw a second time.
  try {
    return classify(err);
  } catch {
    return "error";
  }
}

function classify(err: unknown): StrictReadFailure {
  const e = err as {
    response?: {
      status?: number;
      data?: { error?: string | { errors?: Array<{ reason?: string }> } | null };
    };
    status?: unknown;
    code?: string | number;
    name?: string;
    message?: string;
  };
  // Google errors carry the status on the response; Microsoft Graph's on the error.
  const status = e?.response?.status ?? (typeof e?.status === "number" ? e.status : undefined);
  const message = String(e?.message ?? "");
  if (status === 401) return "auth";
  // A dead refresh token comes back from the token endpoint as a 400 invalid_grant.
  if (
    status === 400 &&
    (e.response?.data?.error === "invalid_grant" || /invalid[_ ]grant/i.test(message))
  ) {
    return "auth";
  }
  if (status === 403) return isRateLimit(e) ? "error" : "forbidden";
  if (status !== undefined) return "error";
  if (
    e?.name === "AbortError" ||
    e?.name === "TimeoutError" ||
    e?.code === "ETIMEDOUT" ||
    e?.code === "ECONNABORTED"
  ) {
    return "timeout";
  }
  if (/invalid[_ ]grant|invalid[_ ]token|unauthori[sz]ed/i.test(message)) return "auth";
  if (/timeout|timed out/i.test(message)) return "timeout";
  return "error";
}

const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);

function isRateLimit(e: {
  response?: { data?: { error?: string | { errors?: Array<{ reason?: string }> } | null } };
}): boolean {
  const error = e.response?.data?.error;
  const errors: unknown[] =
    error && typeof error === "object" && Array.isArray(error.errors) ? error.errors : [];
  return errors.some((entry) => {
    const reason = (entry as { reason?: unknown } | null)?.reason;
    return typeof reason === "string" && RATE_LIMIT_REASONS.has(reason);
  });
}
