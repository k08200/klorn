/**
 * GET /api/mobile/update: tells an old copy of the phone app to update.
 *
 * The app carries its own screens, so a copy on someone's phone stays as it is
 * until the store updates it. When the API can no longer serve an old version,
 * MOBILE_MIN_VERSION_IOS / MOBILE_MIN_VERSION_ANDROID names the lowest one that
 * still works, and every older copy shows "please update" instead of failing.
 * Unset (the default) or not a version: nobody is asked. An app whose header is
 * missing or unreadable is never asked either.
 *
 * A minimum above the version in the store would lock everybody out with nothing
 * to update to. So it counts only up to MOBILE_PUBLISHED_VERSION_IOS / _ANDROID,
 * the version the store gives everyone; above it, or without it, the minimum is
 * refused as a whole and the log says so at start.
 */
import type { MobileUpdateResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";

type Platform = "ios" | "android";
type Version = readonly [number, number, number];

const APP_HEADER = /^(ios|android)\/(\d{1,5}(?:\.\d{1,5}){1,2})$/;
const VERSION = /^\d{1,5}(?:\.\d{1,5}){1,2}$/;
const ANDROID_STORE_URL = "https://play.google.com/store/apps/details?id=ai.klorn.app";

function parseVersion(value: string | undefined): Version | null {
  const text = value?.trim() ?? "";
  if (!VERSION.test(text)) return null;
  const [major = 0, minor = 0, patch = 0] = text.split(".").map(Number);
  return [major, minor, patch];
}

function isBelow(version: Version, minimum: Version): boolean {
  for (const [i, part] of version.entries()) {
    const least = minimum[i] ?? 0;
    if (part !== least) return part < least;
  }
  return false;
}

const SETTINGS = {
  ios: { minimum: "MOBILE_MIN_VERSION_IOS", published: "MOBILE_PUBLISHED_VERSION_IOS" },
  android: { minimum: "MOBILE_MIN_VERSION_ANDROID", published: "MOBILE_PUBLISHED_VERSION_ANDROID" },
} as const;

/** The minimum in force, or why the one that is set is not. */
export function minimumFor(
  platform: Platform,
  env: NodeJS.ProcessEnv,
): { minimum: Version | null; refused: string | null } {
  const names = SETTINGS[platform];
  if (!env[names.minimum]?.trim()) return { minimum: null, refused: null };
  const refuse = (why: string) => ({
    minimum: null,
    refused: `${names.minimum} is ignored: ${why}`,
  });
  const minimum = parseVersion(env[names.minimum]);
  if (!minimum) return refuse("it is not a version like 1.2.0");
  const published = parseVersion(env[names.published]);
  if (!published) return refuse(`${names.published} does not name the version in the store`);
  if (isBelow(published, minimum)) return refuse(`it is above ${names.published}`);
  return { minimum, refused: null };
}

/** The App Store address holds an id Apple gives the app, so it is a setting. */
function storeUrlFor(platform: Platform, env: NodeJS.ProcessEnv): string | null {
  if (platform === "android") return ANDROID_STORE_URL;
  const url = env.MOBILE_STORE_URL_IOS?.trim() ?? "";
  return url.startsWith("https://apps.apple.com/") ? url : null;
}

export function mobileUpdateFor(
  header: unknown,
  env: NodeJS.ProcessEnv = process.env,
): MobileUpdateResponse {
  const match = typeof header === "string" ? APP_HEADER.exec(header) : null;
  if (!match) return { required: false, storeUrl: null };
  const platform = match[1] as Platform;
  const version = parseVersion(match[2]);
  const { minimum } = minimumFor(platform, env);
  return {
    required: version !== null && minimum !== null && isBelow(version, minimum),
    storeUrl: storeUrlFor(platform, env),
  };
}

export async function mobileUpdateRoutes(app: FastifyInstance) {
  for (const platform of ["ios", "android"] as const) {
    const { refused } = minimumFor(platform, process.env);
    if (refused) app.log.error(`Phone app update: ${refused}. No copy is asked to update.`);
  }
  app.get(
    "/update",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply): Promise<MobileUpdateResponse> => {
      reply.header("Cache-Control", "no-store");
      return mobileUpdateFor(request.headers["x-klorn-app"]);
    },
  );
}
