/** What the Profile and data page checks before it asks the server, and says after. */
import { isApiError } from "../../api/client";
import type { MessageKey } from "../../i18n";

/** routes/auth.ts: 8 characters at least, 200 at most (the fields stop there). */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;
export const NAME_MAX = 120;

export interface PasswordForm {
  /** The account has a password, so the current one is asked for. */
  has: boolean;
  current: string;
  next: string;
  again: string;
}

/** The first problem with the form, or null when it may be sent. */
export function passwordProblem({ has, current, next, again }: PasswordForm): MessageKey | null {
  if (has && !current) return "profile.password.error.currentEmpty";
  if (next.length < PASSWORD_MIN || !next.trim()) return "register.error.password";
  if (next !== again) return "profile.password.error.mismatch";
  return null;
}

/**
 * What a failed password write says; "unknown" when no answer came (it may have
 * gone through) and "ended" when the 401 is about the session, not the password.
 */
export function passwordFailure(err: unknown): MessageKey | "unknown" | "ended" {
  if (!isApiError(err)) return "profile.password.error.failed";
  if (err.isOffline) return "unknown";
  if (err.status === 401) {
    return err.serverMessage === "Current password is incorrect"
      ? "profile.password.error.current"
      : "ended";
  }
  if (err.status === 429) return "profile.password.error.tooMany";
  return "profile.password.error.failed";
}

export function exportFileName(now: Date): string {
  return `klorn-export-${now.toISOString().slice(0, 10)}.json`;
}
