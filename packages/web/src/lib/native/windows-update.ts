/**
 * "Klorn 0.4.1 is ready" in the installed Windows app (apps/desktop-win): which
 * version the feed offers, and whether this app is older.
 *
 * The feed is a file of this web app, /desktop-win/latest.json, one small PR
 * per release. No file means no offer. Whatever else answers at that address
 * (a sign-in page, a 404 page) is not a feed either: only the exact shape
 * below counts, and only with the installer's address on our own release of
 * that version. So the page can open nothing else, whatever the file says.
 *
 * Pure: pinned by the api vitest suite (web-windows-update.test.ts).
 */

export const FEED_PATH = "/desktop-win/latest.json";
export const PLATFORM = "windows-x86_64";
const RELEASES = "https://github.com/k08200/klorn/releases/download";
/** From here on the installer's name carries its version. */
const NAMED_FROM = "0.4.1";

export interface WindowsRelease {
  version: string;
  url: string;
}

type Version = readonly [number, number, number];

function parseVersion(value: unknown): Version | null {
  const match = typeof value === "string" ? /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(value) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `a` is a higher version than `b`; false when either is not one. */
export function isNewer(a: unknown, b: unknown): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  const at = x.findIndex((part, i) => part !== y[i]);
  return at >= 0 && (x[at] ?? 0) > (y[at] ?? 0);
}

/** Where the installer of a version is published. */
export function installerUrl(version: string): string {
  const name = isNewer(NAMED_FROM, version)
    ? "Klorn-windows-setup.exe"
    : `Klorn-windows-setup-${version}.exe`;
  return `${RELEASES}/desktop-win-v${version}/${name}`;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** The release a feed names; null when this is not our feed. */
export function parseFeed(raw: unknown): WindowsRelease | null {
  const { version, platforms } = record(raw);
  const url = record(record(platforms)[PLATFORM]).url;
  if (typeof version !== "string" || !parseVersion(version)) return null;
  return url === installerUrl(version) ? { version, url } : null;
}

/** "Later" holds until the next local day, for that version only. */
export function laterMark(version: string, now: Date): string {
  return `${version} ${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

/** What to offer: a newer release that was not put off today. An app whose version cannot be read is offered nothing. */
export function updateOffer(input: {
  installed: unknown;
  feed: WindowsRelease | null;
  later: string | null;
  now: Date;
}): WindowsRelease | null {
  const { installed, feed, later, now } = input;
  if (!feed || !isNewer(feed.version, installed)) return null;
  return later === laterMark(feed.version, now) ? null : feed;
}
