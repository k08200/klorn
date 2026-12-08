// Pages that stay reachable while NO mail source is attached. Free of React
// and Next imports so packages/api can test it (the web package has no
// unit-test runner). Shared by AuthGuard (which sends everything else to
// /onboarding) and the social sign-in landing (lib/social-sign-in.ts).
//
// /onboarding is the gate itself; /settings is where the user manages
// connections (including Naver IMAP — the non-Google way to attach mail);
// /billing must be reachable so a user can upgrade BEFORE connecting
// (otherwise a paying customer is bounced to onboarding and can never check
// out); any path under /auth or /login is the sign-in flow. /today
// (UNIFIED_HOME) shows its own "Connect your first account" state; with the
// flag off the page leaves for /inbox, which is gated as before.
const MAIL_OPTIONAL_PREFIXES: readonly string[] = [
  "/onboarding",
  "/today",
  "/settings",
  "/billing",
  "/usage",
  "/login",
  "/auth",
  // Accepting an organization invite needs no mailbox connected first.
  "/team-invite",
];

/** The path part of a same-origin href: everything before "?" or "#". */
export function pathOfHref(href: string): string {
  const end = href.search(/[?#]/);
  return end === -1 ? href : href.slice(0, end);
}

/** Whether `href` (a pathname, or a path with a query) opens without a mailbox. */
export function isMailOptionalPath(href: string): boolean {
  const path = pathOfHref(href);
  return MAIL_OPTIONAL_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}
