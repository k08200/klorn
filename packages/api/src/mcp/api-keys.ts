/**
 * API keys — machine credentials for the MCP endpoint, and ONLY the MCP
 * endpoint: requireAuth/getUserId never accept one, so a leaked key's blast
 * radius is the MCP toolset, not the whole account (no billing, no devices,
 * no auth surface). Only the SHA-256 hash is stored — the Device.tokenHash /
 * one-time-token standard — and the raw key is shown once at creation.
 */

import crypto from "node:crypto";
import type { ApiKeyPermissionWire } from "@klorn/contract";
import { prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import { type CredentialPrefix, mintCredential } from "./credential-mark.js";
import {
  bearerToken,
  effectivePermission,
  lastUsedNeedsBump,
  type McpPrincipal,
} from "./principal.js";

const KEY_PREFIX = "klorn_sk_" satisfies CredentialPrefix;
/** Chars of the raw key kept for display ("klorn_sk_ab12cd"). */
const DISPLAY_PREFIX_CHARS = 15;
/** Active (unrevoked) keys per user — a bound, not a product tier. */
export const MAX_ACTIVE_KEYS = 5;

/**
 * Runtime members of the wire type — @klorn/contract is type-only, so they
 * cannot be imported from it. Typed as a Record so that adding a member to
 * ApiKeyPermissionWire fails the build until it is listed here. Web keeps its
 * own copy (step A3).
 */
const PERMISSION_TABLE: Record<ApiKeyPermissionWire, true> = { read: true, read_write: true };
const PERMISSIONS: ReadonlySet<string> = new Set(Object.keys(PERMISSION_TABLE));

/** Every key that existed before the column, and every key minted without a choice. */
export const DEFAULT_API_KEY_PERMISSION: ApiKeyPermissionWire = "read";

export function isApiKeyPermission(value: unknown): value is ApiKeyPermissionWire {
  return typeof value === "string" && PERMISSIONS.has(value);
}

export function hashApiKey(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function mintApiKey(): { token: string; tokenHash: string; prefix: string } {
  const token = mintCredential(KEY_PREFIX);
  return { token, tokenHash: hashApiKey(token), prefix: token.slice(0, DISPLAY_PREFIX_CHARS) };
}

/**
 * Resolve an Authorization header to the key's owner and permission. Null on
 * anything that is not a live key — including JWTs and junk, which are
 * rejected by shape before any DB read. lastUsedAt is bumped fire-and-forget:
 * it is display metadata, and a write failure must never fail the request.
 */
export async function authenticateApiKey(
  authHeader: string | undefined,
): Promise<McpPrincipal | null> {
  const token = bearerToken(authHeader);
  if (!token?.startsWith(KEY_PREFIX)) return null;
  const key = await prisma.apiKey.findUnique({
    where: { keyHash: hashApiKey(token) },
    select: { id: true, userId: true, permission: true, revokedAt: true, lastUsedAt: true },
  });
  if (!key || key.revokedAt) return null;
  const now = new Date();
  if (lastUsedNeedsBump(key.lastUsedAt, now)) {
    void prisma.apiKey
      .update({ where: { id: key.id }, data: { lastUsedAt: now } })
      .catch((err: unknown) =>
        captureDbFailure("[MCP] API key last-used bump failed", err, {
          tags: { scope: "api-key.last-used" },
          extra: { keyId: key.id },
        }),
      );
  }
  return {
    userId: key.userId,
    keyId: key.id,
    permission: effectivePermission(key.permission),
  };
}
