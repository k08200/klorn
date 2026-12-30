import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { writeBuildMark } from "./scripts/build-mark.mjs";
import { copyPdfAssets } from "./scripts/pdf-assets.mjs";

// The PDF viewer's worker, character maps and fonts, from our own site.
copyPdfAssets();

// Production's API is api.klorn.ai, Klorn's own name for it, so the host
// behind it can change with a DNS record and no client release
// (docs/deploy/oracle-cloud.md). It replaced the Render host name the web app
// called before.
const PRODUCTION_API_URL = "https://api.klorn.ai";
const apiUrl =
  process.env.NEXT_PUBLIC_API_URL ||
  (process.env.NODE_ENV === "production" ? PRODUCTION_API_URL : undefined);

// Transitional: Windows app builds released before the switch inject a bridge
// into this page that still calls the Render host directly
// (apps/desktop-win/src-tauri/src/bridge.rs, API_ORIGIN). Allowed only next to
// the production default, and removed once Render is retired
// (docs/deploy/oracle-cloud.md, step 11).
const LEGACY_API_URL = "https://klorn-api.onrender.com";
const legacyConnectSrc =
  apiUrl === PRODUCTION_API_URL ? ` ${LEGACY_API_URL} wss://klorn-api.onrender.com` : "";

// The Google Picker (step D5c of docs/providers/unified-platform-plan.md) is
// compiled in only when the web is built with NEXT_PUBLIC_GOOGLE_DRIVE_PICKER=on
// (exactly "on"), and only then may the CSP load Google's loader script and the
// Picker's frame. Unset, the policy is byte for byte what it was before D5c
// (scripts/check-csp.mjs pins it) and the Picker module is not in the bundle.
const googleDrivePicker = process.env.NEXT_PUBLIC_GOOGLE_DRIVE_PICKER === "on";
const pickerScriptSrc = googleDrivePicker ? " https://apis.google.com" : "";
const pickerFrameSrc = googleDrivePicker ? " https://docs.google.com" : "";

// MCP OAuth consent (step A7, docs/mcp/oauth-authorization-server.md): the
// consent page calls the OAuth issuer host, which need not be the API
// base above. The browser binding cookie lives on the issuer host and travels
// only same-site, so the page cannot use another site's API base. Compiled in only
// when NEXT_PUBLIC_MCP_OAUTH_API_URL is set; unset, the policy is byte for byte
// what it was (scripts/check-csp.mjs pins both). The value is spliced into the
// policy, so anything but a bare origin fails the build (loopback http only
// outside production builds, where the page itself refuses it too).
const mcpOAuthApiUrl = (process.env.NEXT_PUBLIC_MCP_OAUTH_API_URL ?? "").trim();
const mcpOAuthOrigin =
  process.env.NODE_ENV === "production"
    ? /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/
    : /^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d{1,5})?$/;
if (mcpOAuthApiUrl && !mcpOAuthOrigin.test(mcpOAuthApiUrl)) {
  throw new Error("NEXT_PUBLIC_MCP_OAUTH_API_URL must be a bare origin, e.g. https://api.klorn.ai");
}
const mcpOAuthConnectSrc = mcpOAuthApiUrl && mcpOAuthApiUrl !== apiUrl ? ` ${mcpOAuthApiUrl}` : "";

// CSP only makes sense against the production API origin; in dev the API host
// varies (localhost/127.0.2.x) and React Refresh needs eval, so we skip it there.
const apiWsUrl = apiUrl?.replace("https://", "wss://").replace("http://", "ws://");
const contentSecurityPolicy = [
  "default-src 'self'",
  // Next.js injects inline bootstrap scripts; without a nonce setup
  // 'unsafe-inline' is required for the app to boot at all.
  // Paddle.js (hosted checkout overlay) is an allowed external script. The
  // wildcard covers the sandbox host too: sandbox serves from
  // sandbox-cdn.paddle.com, live from cdn.paddle.com.
  `script-src 'self' 'unsafe-inline' https://*.paddle.com${pickerScriptSrc}`,
  // Paddle's overlay pulls its own stylesheet. Without this the checkout
  // iframe mounts and the transaction is created, but the overlay renders
  // unstyled and invisible — the upgrade button looked like it reloaded the
  // page and did nothing (2026-08-12):
  //   Loading the stylesheet 'https://sandbox-cdn.paddle.com/paddle/v2/assets/
  //   css/paddle.css' violates ... "style-src 'self' 'unsafe-inline'"
  "style-src 'self' 'unsafe-inline' https://*.paddle.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${apiUrl ?? ""} ${apiWsUrl ?? ""}${legacyConnectSrc}${mcpOAuthConnectSrc} https://*.sentry.io https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.paddle.com`,
  "media-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `frame-src https://*.paddle.com https://*.paddle.io${pickerFrameSrc}`,
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
]
  .join("; ")
  .replace(/\s+/g, " ");

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // The app is same-origin (the API lives on its own host with its own CORS
  // allowlist), so no resource here needs to be readable cross-origin. Pin
  // Access-Control-Allow-Origin to our own origin to override Vercel's default
  // wildcard on static assets — the wildcard is the #1 CASA Tier 2 DAST finding
  // for Vercel apps (security hardening for Google restricted-scope review 2026-07-20).
  { key: "Access-Control-Allow-Origin", value: "https://app.klorn.ai" },
  { key: "Vary", value: "Origin" },
  // Suppress framework/server fingerprinting (information disclosure finding).
  { key: "X-Powered-By", value: "" },
  ...(process.env.NODE_ENV === "production"
    ? [
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
      ]
    : []),
];

// Static export for Cloudflare Pages (docs/deploy/cloudflare-pages.md), which
// serves production. A plain build is the Next server build (`next start`,
// Dockerfile.web) that self-hosters run; KLORN_STATIC_EXPORT=1 (exactly "1")
// writes a static site to out/ instead. A static site cannot
// run headers() or redirects(), so public/_headers and public/_redirects
// carry them there, and scripts/cloudflare-pages.test.mjs keeps both files
// identical to the rules below.
const staticExport = process.env.KLORN_STATIC_EXPORT === "1";

// Dev-only routes are named `page.dev.tsx` (e.g. app/dev/primitives). Only
// non-production builds treat `dev.tsx` as a page extension, so in production
// the route does not exist at all — a real 404 and no chunk in the build.
//
// Dynamic routes (`[id]`) have one page per build mode, picked the same way:
// `page.dynamic.tsx` renders per request on the Next server, exactly as
// before; `page.static.tsx` prerenders the single shell the static export
// serves for every id (public/_redirects rewrites to it, and the page reads
// the id from the URL — src/lib/route-param.ts).
const DEFAULT_PAGE_EXTENSIONS = ["tsx", "ts", "jsx", "js"];
const pageExtensions = [
  ...(process.env.NODE_ENV === "production" ? [] : ["dev.tsx"]),
  staticExport ? "static.tsx" : "dynamic.tsx",
  ...DEFAULT_PAGE_EXTENSIONS,
];

async function headers() {
  // Authenticated app pages must not be cached by proxies/shared browsers —
  // even though the HTML itself carries no PII (data is fetched client-side),
  // CASA/DAST flags any cacheable authenticated route. Static assets keep
  // their own immutable caching (this only matches these page prefixes).
  const noStore = [{ key: "Cache-Control", value: "private, no-store" }];
  const authedPrefixes =
    "inbox|briefing|calendar|chat|email|graph|settings|billing|admin|onboarding|playground|oauth";
  // Hashed build assets never change under the same URL. Next and Vercel
  // already send this value for /_next/static; it is spelled out so the
  // static export's _headers carries it too (Cloudflare Pages otherwise
  // serves every asset with max-age=0 and the browser revalidates each one).
  const immutable = [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }];
  return [
    { source: "/(.*)", headers: securityHeaders },
    { source: `/:path(${authedPrefixes})`, headers: noStore },
    { source: `/:path(${authedPrefixes})/:rest*`, headers: noStore },
    // The static export serves those pages' RSC payload as /inbox.txt etc.
    // (the Next server answers `/inbox` + `RSC: 1`, covered above).
    { source: `/:path(${authedPrefixes}).txt`, headers: noStore },
    { source: "/_next/static/:path*", headers: immutable },
  ];
}

async function redirects() {
  return [
    { source: "/dashboard", destination: "/inbox", permanent: false },
    { source: "/tasks", destination: "/inbox", permanent: false },
    { source: "/notes", destination: "/files", permanent: false },
    { source: "/contacts", destination: "/email/candidates", permanent: false },
    { source: "/reminders", destination: "/inbox", permanent: false },
    { source: "/skills", destination: "/settings", permanent: false },
    { source: "/notifications", destination: "/briefing", permanent: false },
    { source: "/workspace", destination: "/files", permanent: false },
  ];
}

const nextConfig: NextConfig = {
  pageExtensions,
  // An export writes its site into distDir, so the static build gets out/ and
  // never overwrites the server build's .next.
  distDir: staticExport ? "out" : process.env.NEXT_DEV_DIST === "1" ? ".next-dev" : ".next",
  outputFileTracingRoot: path.join(import.meta.dirname, "../../"),
  ...(staticExport ? { output: "export" as const } : { headers, redirects }),
  allowedDevOrigins: [
    "127.0.0.1",
    "127.0.0.1:8001",
    "127.0.2.2",
    "127.0.2.2:8001",
    "127.0.2.3",
    "127.0.2.3:8001",
  ],
  env: {
    ...(apiUrl ? { NEXT_PUBLIC_API_URL: apiUrl } : {}),
    // The Picker switch is always defined ("" when off) so the bundler can drop
    // the Picker's dynamic import, not just skip it at run time.
    NEXT_PUBLIC_GOOGLE_DRIVE_PICKER: googleDrivePicker ? "on" : "",
    // The MCP OAuth consent page's API origin (validated above); "" when off.
    NEXT_PUBLIC_MCP_OAUTH_API_URL: mcpOAuthApiUrl,
  },
  images: {
    formats: ["image/avif", "image/webp"],
  },
};

/**
 * How an open window learns of a new version (src/lib/app-update.ts). The mark
 * is made where the pages are: `next start` serves an older build, and
 * a mark made then would ask every window to refresh for nothing.
 */
export default function config(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_SERVER) return nextConfig;
  return { ...nextConfig, env: { ...nextConfig.env, NEXT_PUBLIC_WEB_BUILD: writeBuildMark() } };
}
