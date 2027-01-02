import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { FastifyReply, FastifyRequest } from "fastify";
import jwt, { type SignOptions } from "jsonwebtoken";
import { endAllSessions, endSessions } from "./auth/end-sessions.js";
import { getEffectivePlan } from "./billing/stripe.js";
import { db, prisma } from "./db.js";
import { isDevOrTestEnv } from "./env.js";
import { effectivePlan } from "./org/effective-tier.js";
import { localEventSource } from "./pim/calendar-rows.js";
import { captureDbFailure, dbFailureFacts, logDbFailure } from "./report-db-failure.js";

/**
 * Every JWT_SECRET value that ships in this repo: `.env.example`,
 * `.env.selfhost.example` and the dev fallback below. All are public, so outside
 * dev/test they are refused exactly like an unset secret, in any letter case.
 * The self-host CLI (packages/cli/src/checks/env-checks.ts) separately flags
 * the `.env.selfhost.example` value and any secret under 32 characters.
 */
const PUBLIC_JWT_SECRET_PLACEHOLDERS: ReadonlySet<string> = new Set([
  "change-me-in-production",
  "change-me-long-random-string",
  "klorn-dev-secret-do-not-use-in-production",
]);

/**
 * The signing secret for every JWT. Falls back to a hardcoded string that is
 * PUBLIC in this repo — so that fallback may only ever be reached in
 * development/test. Any other environment with no JWT_SECRET throws at load:
 * the old `NODE_ENV === "production"` gate failed open for unset/"staging"/a
 * "prod" typo, letting anyone who reads the repo forge a valid token for any
 * user (a full auth bypass). Exported so it is unit-testable without importing
 * the whole module (which starts DB/side-effect imports at load).
 */
export function resolveEffectiveJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret) {
    if (!isDevOrTestEnv() && PUBLIC_JWT_SECRET_PLACEHOLDERS.has(secret.trim().toLowerCase())) {
      throw new Error(
        `JWT_SECRET is still the example value from this repo (NODE_ENV is "${process.env.NODE_ENV ?? "unset"}"). ` +
          "That value is public, so anyone could forge a session token. " +
          "Generate your own with `openssl rand -hex 32` and set it as JWT_SECRET.",
      );
    }
    return secret;
  }
  if (!isDevOrTestEnv()) {
    throw new Error(
      `JWT_SECRET must be set when NODE_ENV is "${process.env.NODE_ENV ?? "unset"}". ` +
        "Refusing to sign tokens with the public dev secret outside development/test.",
    );
  }
  console.warn("[AUTH] JWT_SECRET not set — using the insecure public dev secret (dev/test only).");
  return "klorn-dev-secret-do-not-use-in-production";
}

const EFFECTIVE_SECRET = resolveEffectiveJwtSecret();
const TOKEN_EXPIRY = "7d";

/**
 * The seeded `demo-user` account (demo@klorn.ai / password "demo") is a shared,
 * fixed-credential account whose password is public in this repo. It may only
 * ever exist or be reachable in a non-production dev/preview environment that
 * has explicitly opted in. Every demo path — the anonymous fallback in
 * getUserId/websocket, the startup seeding in ensureDemoUser, and the
 * password-login route — gates on this single predicate so they can never
 * drift apart (a seeded row + an ungated /login is a public-credential auth
 * bypass into a real account).
 */
export function isDemoAccessEnabled(): boolean {
  return isDevOrTestEnv() && process.env.ENABLE_DEMO_USER === "true";
}

/**
 * Whether `email` is in ADMIN_EMAILS. `userId` is the account asking, for the
 * audit line: a leaked ADMIN_EMAILS env can be traced after the fact by the
 * accounts it admitted, without the log holding their addresses.
 */
export function isAdminEmail(email: string | null | undefined, userId: string): boolean {
  if (!email) return false;
  const adminEmails = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const allowed = adminEmails.includes(email.trim().toLowerCase());
  if (allowed) {
    console.log(`[AUDIT][ADMIN_ENV] env-granted admin access for user ${userId}`);
  }
  return allowed;
}

export interface JwtPayload {
  userId: string;
  email: string;
  sessionId?: string;
  /** Native deep-link relay target — set only on desktop/native login-state tokens. */
  appScheme?: string;
  /** Login binding (auth/exchange-codes.ts) — set only on web login-state tokens. */
  lb?: string;
}

export function signToken(
  payload: JwtPayload,
  expiresIn: SignOptions["expiresIn"] = TOKEN_EXPIRY,
): string {
  return jwt.sign(
    { ...payload, sessionId: payload.sessionId || crypto.randomUUID() },
    EFFECTIVE_SECRET,
    {
      expiresIn,
    },
  );
}

export function verifyToken(token: string): JwtPayload {
  // Pin the algorithm family: with a string secret jsonwebtoken already
  // refuses asymmetric/none, but an explicit allowlist keeps that guarantee
  // if key handling ever changes (security audit 2026-07-20).
  return jwt.verify(token, EFFECTIVE_SECRET, { algorithms: ["HS256"] }) as JwtPayload;
}

/**
 * True when a token was minted before the user's sessions were globally
 * invalidated. A password reset stamps `User.sessionsInvalidatedAt`; the JWT
 * `iat` claim (whole seconds, set by jwt.sign) is compared against that instant.
 *
 * This closes the reset-password bypass: reset wipes the Device table, dropping
 * the user to zero devices, which tripped the "no devices = legacy session,
 * allow through" branch in isDeviceSessionValid and re-accepted every
 * still-unexpired stolen JWT. The epoch check rejects those tokens regardless
 * of device rows. A `<` (strict) compare in whole seconds means a token minted
 * in the same second as the reset survives — a sub-second window that favors
 * not logging out the legitimate user, who re-logs in with a fresh `iat`.
 */
export function isTokenRevokedByEpoch(
  payload: JwtPayload,
  sessionsInvalidatedAt: Date | null | undefined,
): boolean {
  if (!sessionsInvalidatedAt) return false;
  const iat = (payload as { iat?: number }).iat;
  if (typeof iat !== "number") return false;
  return iat < Math.floor(sessionsInvalidatedAt.getTime() / 1000);
}

/** Load the user's session epoch and decide whether this token is revoked. */
export async function sessionRevokedForToken(payload: JwtPayload): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { sessionsInvalidatedAt: true },
  });
  return isTokenRevokedByEpoch(payload, user?.sessionsInvalidatedAt);
}

// 12 ≈ 250ms/hash on dev hardware (~4x cost 10) — paid once per register/
// change/reset; login-path upgrades are fire-and-forget so sign-in never
// waits on the rehash.
export const BCRYPT_COST = 12;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/**
 * True when a stored hash predates the current cost factor. Malformed input
 * must never throw out of the login path — it reports "no upgrade" and
 * comparePassword stays the sole rejector.
 */
export function passwordHashNeedsUpgrade(hash: string): boolean {
  try {
    const rounds = bcrypt.getRounds(hash);
    return Number.isFinite(rounds) && rounds < BCRYPT_COST;
  } catch {
    return false;
  }
}

export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Thrown by getUserId when the request carries no valid session token. Its
 * 401 statusCode makes the global error handler answer 401 with the standard
 * `{ error }` envelope — a plain Error surfaced as a 500, which told a client
 * "the server broke, retry" instead of "sign in" and paged Sentry for nothing.
 */
export class AuthenticationRequiredError extends Error {
  readonly statusCode = 401;

  constructor() {
    super("Authentication required");
    this.name = "AuthenticationRequiredError";
  }
}

/**
 * Extract userId from the Authorization header (JWT signature + expiry only)
 * or fall back to "demo-user" where demo access is enabled.
 *
 * It does NOT check that the session is still active — that is requireAuth's
 * job, and the route-auth guard (security/route-auth-guard.ts) puts it in
 * front of every route that is not explicitly exempt.
 */
export function getUserId(request: FastifyRequest): string {
  const auth = request.headers.authorization;
  if (auth?.startsWith("Bearer ")) {
    try {
      const payload = verifyToken(auth.slice(7));
      return payload.userId;
    } catch {
      // invalid token — fall through
    }
  }
  // Demo-user fallback is OFF by default (see isDemoAccessEnabled): requires
  // NODE_ENV in {development,test} AND ENABLE_DEMO_USER === "true". This prevents
  // accidental anonymous access on staging/preview/prod deploys.
  if (isDemoAccessEnabled()) {
    return "demo-user";
  }
  throw new AuthenticationRequiredError();
}

/**
 * The session requireAuth already verified for an in-flight request. The
 * route-auth guard runs requireAuth at onRequest, and many routes declare it
 * again as a preHandler; the second call reuses the first verdict instead of
 * repeating the database round trip. Keyed weakly by the request object, so an
 * entry lives exactly as long as its request — nothing to bound or expire.
 */
const verifiedSessions = new WeakMap<FastifyRequest, { token: string; userId: string }>();

/**
 * The `code` of the 503 a session check answers when the database could not
 * decide it. Clients treat it as "retry", never as "signed out".
 */
export const SESSION_CHECK_UNAVAILABLE_CODE = "SESSION_CHECK_UNAVAILABLE";
const SESSION_CHECK_RETRY_AFTER_SECONDS = 5;

const SESSION_ENDED = {
  error: "Session expired. Please log in again.",
  code: "DEVICE_KICKED",
} as const;

/**
 * What the session's database checks settled to. A session is "active" only
 * when EVERY check answered and none ended it; a check that threw leaves it
 * "unavailable" (undecided), unless another check definitively ended it.
 */
export type SessionVerdict =
  | { kind: "active" }
  | { kind: "ended" }
  | { kind: "unavailable"; error: unknown };

function settleSessionChecks(
  results: ReadonlyArray<PromiseSettledResult<boolean>>,
): SessionVerdict {
  // Each check resolves true when the session is still live by its rule.
  if (results.some((r) => r.status === "fulfilled" && !r.value)) return { kind: "ended" };
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) return { kind: "unavailable", error: failed.reason };
  return { kind: "active" };
}

/**
 * The session checks every bearer of a verified JWT must pass: the device was
 * not kicked by another login, and the token predates no global revocation
 * (password reset). Shared by requireAuth and the WebSocket handshake so the
 * two can't drift: a check that threw is "unavailable" (retry), never "ended".
 */
export async function checkSessionActive(
  rawToken: string,
  payload: JwtPayload,
): Promise<SessionVerdict> {
  return settleSessionChecks(
    await Promise.allSettled([
      isDeviceSessionValid(rawToken),
      sessionRevokedForToken(payload).then((revoked) => !revoked),
    ]),
  );
}

/**
 * At most one Sentry report per this interval per process: in a database
 * outage every authenticated request fails the session check, and one event
 * says as much as thousands. Every failure is still logged.
 */
const SESSION_CHECK_REPORT_INTERVAL_MS = 30_000;
let lastSessionCheckReportAt = Number.NEGATIVE_INFINITY;

export function reportSessionCheckFailure(err: unknown): void {
  const now = Date.now();
  if (now - lastSessionCheckReportAt < SESSION_CHECK_REPORT_INTERVAL_MS) return;
  lastSessionCheckReportAt = now;
  captureDbFailure("[AUTH] session check failed", err, {
    tags: { scope: "auth.session-check" },
  });
}

/**
 * The database could not answer a session check (pool timeout, dropped
 * connection), or the reads of GET /api/auth/me after one. The session was
 * never shown to be ended, so this is not a 401 —
 * a 401 signs the client out. A retryable 503 that lets nothing through: the
 * client retries and keeps its session. Logged and reported; the error text
 * never reaches the caller.
 */
export function sendSessionCheckUnavailable(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
) {
  request.log.error({ failure: dbFailureFacts(err) }, "session check failed: database unavailable");
  reportSessionCheckFailure(err);
  return reply.code(503).header("Retry-After", String(SESSION_CHECK_RETRY_AFTER_SECONDS)).send({
    error: "Couldn't verify your session right now. Please try again.",
    code: SESSION_CHECK_UNAVAILABLE_CODE,
    retryable: true,
  });
}

/** The token's payload, or null when its signature or expiry fails. */
export function verifiedPayload(rawToken: string): JwtPayload | null {
  try {
    return verifyToken(rawToken);
  } catch {
    return null;
  }
}

/** Fastify preHandler that requires authentication */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  const auth = request.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "Authentication required" });
  }
  const rawToken = auth.slice(7);
  const verified = verifiedSessions.get(request);
  if (verified?.token === rawToken) {
    (request as unknown as { userId: string }).userId = verified.userId;
    return;
  }
  const payload = verifiedPayload(rawToken);
  if (!payload) return reply.code(401).send({ error: "Invalid or expired token" });
  // Verify the session is still active: device not kicked by another login,
  // AND the token was not issued before a global revocation (password reset).
  const verdict = await checkSessionActive(rawToken, payload);
  if (verdict.kind === "ended") return reply.code(401).send(SESSION_ENDED);
  if (verdict.kind === "unavailable") {
    return sendSessionCheckUnavailable(request, reply, verdict.error);
  }
  // Attach to request for downstream handlers
  (request as unknown as { userId: string }).userId = payload.userId;
  verifiedSessions.set(request, { token: rawToken, userId: payload.userId });
}

/** Fastify preHandler that requires ADMIN role */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  const auth = request.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "Authentication required" });
  }
  const rawToken = auth.slice(7);
  const payload = verifiedPayload(rawToken);
  if (!payload) return reply.code(401).send({ error: "Invalid or expired token" });
  // A native promise: it runs the query once, and is read twice below.
  const userLookup = Promise.resolve(prisma.user.findUnique({ where: { id: payload.userId } }));
  // Admin tokens get the same session-revocation guarantees as requireAuth:
  // a kicked device or a token predating a password reset must lose access.
  const verdict = settleSessionChecks(
    await Promise.allSettled([
      isDeviceSessionValid(rawToken),
      userLookup.then((row) => !isTokenRevokedByEpoch(payload, row?.sessionsInvalidatedAt)),
    ]),
  );
  if (verdict.kind === "ended") return reply.code(401).send(SESSION_ENDED);
  if (verdict.kind === "unavailable") {
    return sendSessionCheckUnavailable(request, reply, verdict.error);
  }
  // Settled "active" means the lookup above resolved; this await reads its value.
  const user = await userLookup;
  // An ADMIN_EMAILS address counts only once verified — the same rule as the
  // /me promotion: register hands out a session before verification, so an
  // unverified row on an unclaimed admin address must not reach admin routes.
  const isEnvAdmin = user?.emailVerified === true && isAdminEmail(user.email, user.id);
  if (!user || (user.role !== "ADMIN" && !isEnvAdmin)) {
    return reply.code(403).send({ error: "Admin access required" });
  }
  (request as unknown as { userId: string }).userId = payload.userId;
}

/** Hash a JWT token to store in the Device table */
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Register a device for the user after login/register.
 * If the user exceeds their plan's device limit, the oldest device is removed.
 * Returns the created device ID.
 */
export async function registerDevice(
  userId: string,
  token: string,
  opts: { deviceName?: string; deviceType?: string; ipAddress?: string },
): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true },
  });
  const limit = await deviceLimitFor(userId, user);

  const device = await db.device.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      deviceName: opts.deviceName || null,
      deviceType: opts.deviceType || "web",
      ipAddress: opts.ipAddress || null,
    },
  });

  // Enforce device limit — remove oldest devices beyond the limit
  if (limit !== Infinity) {
    const devices = await db.device.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: { id: true, tokenHash: true },
    });

    if (devices.length > limit) {
      await endSessions(userId, devices.slice(limit));
    }
  }

  return device.id;
}

/**
 * The device limit for this sign-in: the effective plan's (a Klorn Teams seat
 * counts; no query while TEAMS_ENABLED is closed to the user). The limit
 * evicts the oldest sessions, so a failed seat lookup must not shrink it to
 * the own plan's and sign a seat holder out elsewhere: the sign-in proceeds,
 * the failure is reported, and this sign-in evicts nothing (Infinity). The
 * next sign-in with a healthy lookup enforces the limit again.
 */
async function deviceLimitFor(
  userId: string,
  user: { plan: string; role: string | null } | null,
): Promise<number> {
  try {
    const plan = await effectivePlan({ id: userId, plan: user?.plan || "FREE" });
    return getEffectivePlan(plan, user?.role ?? undefined).deviceLimit;
  } catch (err) {
    logDbFailure("[AUTH] device-limit seat lookup failed — evicting nothing this sign-in", err, {
      ids: { userId },
    });
    captureDbFailure(
      "[AUTH] device-limit seat lookup failed — evicting nothing this sign-in",
      err,
      { tags: { scope: "auth.device-limit.seat-lookup" }, extra: { userId } },
    );
    return Number.POSITIVE_INFINITY;
  }
}

/** Validate that a token's device session is still active */
/**
 * Idle-session window (ASVS V3.3): a token unused for this long is rejected even
 * though its 7-day absolute TTL hasn't elapsed. Device.lastActiveAt is already
 * stamped while a session is used, so this is a cheap check (security audit
 * 2026-07-21, CASA hardening).
 */
const IDLE_SESSION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ACTIVE_STAMP_MS = 60_000;

export async function isDeviceSessionValid(token: string): Promise<boolean> {
  const tHash = hashToken(token);
  const device = await db.device.findUnique({
    where: { tokenHash: tHash },
    select: { id: true, lastActiveAt: true, createdAt: true },
  });
  if (!device) {
    // No device record → this session was logged out or kicked. Reject it.
    // Every real session has registered a device since the Device table shipped
    // (2026-03), and any pre-device-tracking "legacy" token expired long ago
    // (7-day TTL). The old "0 devices = allow through" allowance is therefore
    // dead for legitimate sessions and only re-accepted logged-out/kicked tokens
    // — defeating server-side revocation on the common single-device logout.
    return false;
  }
  // Idle timeout: reject a session dormant past the idle window. lastActiveAt is
  // schema-default now() in production; guard the read so it degrades safely
  // (skip the check) rather than throwing if a row somehow lacks the timestamp.
  const lastActive = device.lastActiveAt?.getTime() ?? device.createdAt?.getTime();
  if (lastActive !== undefined && Date.now() - lastActive > IDLE_SESSION_MS) return false;
  // Non-blocking, and once a minute: everything that reads it counts in days.
  if (lastActive === undefined || Date.now() - lastActive >= ACTIVE_STAMP_MS) {
    db.device
      .update({
        where: { id: device.id },
        data: { lastActiveAt: new Date() },
        select: { id: true },
      })
      .catch(() => {});
  }
  return true;
}

/**
 * Remove a device session (logout) and the alerts that went with it.
 * `pushDeviceId`: the signing-out browser's own id for its push subscription.
 */
export async function removeDeviceSession(token: string, pushDeviceId?: string): Promise<void> {
  const tokenHash = hashToken(token);
  const device = await db.device.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true },
  });
  if (!device) return;
  await endSessions(device.userId, [{ id: device.id, tokenHash }], pushDeviceId);
}

/** The Device row behind a request that passed requireAuth; null when it has none (demo). */
export async function requestSessionId(request: FastifyRequest): Promise<string | null> {
  const token = verifiedSessions.get(request)?.token;
  if (!token) return null;
  const device = await db.device.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true },
  });
  return device?.id ?? null;
}

/** Ensure demo user exists (for unauthenticated use) */
export async function ensureDemoUser() {
  // Never seed the shared fixed-credential demo account outside an explicitly
  // demo-enabled non-prod environment. Its password ("demo") is public in the
  // repo, so a seeded row would let anyone POST /api/auth/login as a real
  // account. Same gate as every other demo path.
  if (!isDemoAccessEnabled()) return;
  const hash = await hashPassword("demo");
  await prisma.user.upsert({
    where: { id: "demo-user" },
    create: {
      id: "demo-user",
      email: "demo@klorn.ai",
      name: "Demo User",
      passwordHash: hash,
    },
    update: {
      email: "demo@klorn.ai",
      name: "Demo User",
      passwordHash: hash,
    },
  });

  // Seed sample data if demo user has no tasks yet
  const taskCount = await prisma.task.count({ where: { userId: "demo-user" } });
  if (taskCount === 0) {
    await seedDemoData();
  }
}

/**
 * Retroactively revoke a previously-seeded demo-user's live access when demo
 * access is disabled (production). ensureDemoUser now stops NEW seeding and
 * /login + Google login block NEW logins, but a demo JWT minted before this
 * shipped stays valid for its 7-day TTL and any existing device session keeps
 * working — the demo account's password is public in the repo. Stamping
 * sessionsInvalidatedAt makes the auth gate reject every pre-existing demo JWT
 * (isTokenRevokedByEpoch), and dropping the device rows kills live sessions.
 * No-op when demo access is enabled, the row is absent, or it was already
 * revoked with no devices left — so this is a cheap idempotent boot-time step.
 */
export async function revokeDemoAccessIfDisabled(): Promise<void> {
  if (isDemoAccessEnabled()) return;
  const demo = await prisma.user.findUnique({
    where: { id: "demo-user" },
    select: { sessionsInvalidatedAt: true },
  });
  if (!demo) return;
  const deviceCount = await prisma.device.count({ where: { userId: "demo-user" } });
  if (demo.sessionsInvalidatedAt && deviceCount === 0) return;
  await endAllSessions("demo-user", async (tx) => {
    await tx.user.update({
      where: { id: "demo-user" },
      data: { sessionsInvalidatedAt: new Date() },
    });
    return true;
  });
}

async function seedDemoData() {
  const uid = "demo-user";
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  // Sample tasks
  await prisma.task.createMany({
    data: [
      {
        userId: uid,
        title: "Final landing page review",
        description: "Check CTA buttons, copy, and mobile responsiveness.",
        status: "IN_PROGRESS",
        priority: "HIGH",
        dueDate: tomorrow,
      },
      {
        userId: uid,
        title: "Prepare Product Hunt launch",
        description: "Draft five screenshots, the tagline, and maker comment.",
        status: "TODO",
        priority: "HIGH",
        dueDate: nextWeek,
      },
      {
        userId: uid,
        title: "Prepare investor meeting materials",
        description: "Update pitch deck v3 and attach the financial model.",
        status: "TODO",
        priority: "URGENT",
        dueDate: tomorrow,
      },
      {
        userId: uid,
        title: "Organize customer feedback",
        description: "Clean up feedback from five early users in the spreadsheet.",
        status: "DONE",
        priority: "MEDIUM",
      },
      {
        userId: uid,
        title: "Draft launch retrospective",
        description: "Theme: how we turned scattered work signals into a decision queue.",
        status: "TODO",
        priority: "LOW",
        dueDate: nextWeek,
      },
    ],
  });

  // Sample notes
  await prisma.note.createMany({
    data: [
      {
        userId: uid,
        title: "Klorn Q2 roadmap",
        content:
          "## Q2 goals\n\n1. Finish two-way Slack integration\n2. Launch team workspaces\n3. Ship desktop app v1.0\n4. Launch on Product Hunt\n\n### KPI\n- 500 MAU\n- 5% paid conversion",
      },
      {
        userId: uid,
        title: "Investor meeting notes",
        content:
          "## ABC Ventures meeting (Mar 28)\n\n- Interest: TAM, competitive differentiation\n- Feedback: decision workflow is clear; team mode should ship soon\n- Next step: follow-up meeting in two weeks",
      },
      {
        userId: uid,
        title: "Competitor analysis",
        content:
          "### Direct competitors\n- Notion AI: document-first, not decision-first\n- ChatGPT: general-purpose, weaker workspace context\n\n### Klorn differentiation\n- Decision queue instead of another inbox\n- Evidence and approval before execution\n- Work graph across mail, calendar, and tasks\n- Background preparation with user control",
      },
    ],
  });

  // Sample contacts
  await prisma.contact.createMany({
    data: [
      {
        userId: uid,
        name: "Minsu Kim",
        email: "minsu@example.com",
        company: "ABC Ventures",
        role: "Investor",
        tags: "investor,vc",
      },
      {
        userId: uid,
        name: "Sujin Lee",
        email: "sujin@example.com",
        company: "TechStartup",
        role: "CTO",
        tags: "partner,technical",
      },
      {
        userId: uid,
        name: "Jihoon Park",
        email: "jihoon@example.com",
        company: "DesignLab",
        role: "Designer",
        tags: "freelance,design",
      },
      {
        userId: uid,
        name: "Sarah Chen",
        email: "sarah@example.com",
        company: "Product Hunt",
        role: "Community Manager",
        tags: "launch,community",
      },
      {
        userId: uid,
        name: "Hana Jung",
        email: "hana@example.com",
        phone: "010-1234-5678",
        company: "Marketing Korea",
        role: "Marketer",
        tags: "marketing,content",
      },
    ],
  });

  // Sample reminders
  const inTwoHours = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const tomorrowMorning = new Date(tomorrow);
  tomorrowMorning.setHours(9, 0, 0, 0);
  await prisma.reminder.createMany({
    data: [
      {
        userId: uid,
        title: "Reply to investor email",
        description: "Send follow-up materials to Minsu Kim at ABC Ventures.",
        remindAt: inTwoHours,
      },
      {
        userId: uid,
        title: "Weekly team meeting",
        description: "Share technical progress with CTO Sujin Lee.",
        remindAt: tomorrowMorning,
      },
    ],
  });

  // Sample calendar events
  const meetingStart = new Date(tomorrow);
  meetingStart.setHours(14, 0, 0, 0);
  const meetingEnd = new Date(tomorrow);
  meetingEnd.setHours(15, 0, 0, 0);
  // Sample events have no Google id, so they are LOCAL (C1) — never GOOGLE.
  await prisma.calendarEvent.createMany({
    data: [
      {
        userId: uid,
        title: "Investor meeting - ABC Ventures",
        startTime: meetingStart,
        endTime: meetingEnd,
        location: "WeWork Gangnam, 3F",
        color: "#d8a45d",
        ...localEventSource(),
      },
      {
        userId: uid,
        title: "Product Hunt launch strategy",
        startTime: new Date(nextWeek.setHours(10, 0, 0, 0)),
        endTime: new Date(nextWeek.setHours(11, 0, 0, 0)),
        meetingLink: "https://meet.google.com/abc-defg-hij",
        color: "#14b8a6",
        ...localEventSource(),
      },
    ],
  });

  console.log("[SEED] Demo data created for demo-user");
}
