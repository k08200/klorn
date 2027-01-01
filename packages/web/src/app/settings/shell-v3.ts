/**
 * SHELL_V3 (shell-ia.md §11, default OFF) as the settings and onboarding
 * screens read it: the server's `user.shellV3` from `/api/auth/me`, true only
 * when the server sends exactly `true`. An older server sends no field, which
 * reads as off, so the legacy screens stay until the flag is turned on.
 *
 * Takes the user as `unknown` on purpose: the field belongs to the shell API
 * (k08200/klorn#1945) and the shared auth `User` type is not this track's to
 * edit, so the reader narrows whatever it is given.
 */
export function shellV3Enabled(user: unknown): boolean {
  if (typeof user !== "object" || user === null) return false;
  return (user as { shellV3?: unknown }).shellV3 === true;
}

/** The phone's list of settings pages in place of the picker: the grouped nav, with LIQUID_GLASS. */
export function settingsPagesEnabled(user: unknown): boolean {
  return shellV3Enabled(user) && (user as { liquidGlass?: unknown }).liquidGlass === true;
}
