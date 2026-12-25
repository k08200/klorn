/**
 * First run (VITE_FIRST_RUN): when it shows, and which of its two steps. Only a
 * user with no mail account starts it; it resumes after the trip to the system
 * browser even if the phone closed the app meanwhile, and never comes back once
 * finished or put off.
 */

/** What this device remembers for a user: started (connecting), or finished / put off. */
export type FirstRunMark = "started" | "done" | null;

export type FirstRunStep = "connect" | "sorting";

export function markOf(stored: string | null): FirstRunMark {
  return stored === "started" || stored === "done" ? stored : null;
}

/**
 * `hasMail` undefined: the server has not said, so nobody is told to connect.
 * `needsReconnect`: Google refused the token of a user who had connected. The
 * server then says "no mail", but this is no new user: the app's own reconnect
 * notice is for them.
 */
export function startsFirstRun(
  mark: FirstRunMark,
  hasMail: boolean | undefined,
  needsReconnect = false,
): boolean {
  if (mark === "done" || hasMail === undefined || needsReconnect) return false;
  return mark === "started" || !hasMail;
}

export function stepOf(hasMail: boolean | undefined): FirstRunStep {
  return hasMail ? "sorting" : "connect";
}
