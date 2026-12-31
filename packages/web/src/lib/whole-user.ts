import { apiFetch, getStoredAuthToken } from "./api";
import { pageInUse } from "./app-update";

/**
 * Who is signed in, with every switch of theirs. The answers of the password
 * sign-in and of registering carry only a short user, without the look their
 * account has: /me is asked before the first page opens. When it is late or
 * fails, the page opens all the same and /me is asked again behind it.
 */

/** How long a person waits at the sign-in button for /me. */
const FIRST_MS = 3_000;
const LATER_MS = 10_000;
/** The pauses before asking again; the last one repeats. */
const PAUSES_MS = [1_000, 5_000, 15_000, 60_000];
/** How often a page in use is looked at again. */
const LOOK_MS = 1_000;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** What /me answers, or null when it fails or takes longer than `limit`. */
export async function wholeUser<T>(token: string, limit = FIRST_MS): Promise<T | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), limit);
  try {
    const { user } = await apiFetch<{ user: T }>(
      "/api/auth/me",
      { headers: { Authorization: `Bearer ${token}` }, signal: stop.signal },
      { redirectOnSessionExpiry: false },
    );
    return user ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks until /me answers and hands the user over at a moment when the page may
 * change under the person: nothing typed, open or being saved. Ends with the
 * session it was started for.
 */
export async function wholeUserLater<T>(token: string, use: (user: T) => void): Promise<void> {
  const mine = () => getStoredAuthToken() === token;
  let user: T | null = null;
  for (let turn = 0; !user; turn++) {
    await pause(PAUSES_MS[Math.min(turn, PAUSES_MS.length - 1)] ?? LATER_MS);
    if (!mine()) return;
    user = await wholeUser<T>(token, LATER_MS);
  }
  while (mine() && pageInUse()) await pause(LOOK_MS);
  if (mine()) use(user);
}
