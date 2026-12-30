/** What the Team screen says about a refusal (routes/orgs.ts answers `{ error, code }`). */
import { isApiError } from "../../api/client";
import type { MessageKey } from "../../i18n";

const REFUSED: Record<string, MessageKey> = {
  INVALID_EMAIL: "team.error.email",
  ALREADY_MEMBER: "team.error.alreadyMember",
  EMAIL_NOT_VERIFIED: "team.error.notVerified",
  MEMBER_LIMIT: "team.error.full",
  INVITE_LIMIT: "team.error.tooMany",
  "rate-limited": "team.error.tooMany",
  /** 502, but certain: the server took the invite back when the email failed. */
  INVITE_EMAIL_FAILED: "team.error.emailFailed",
  OWNER_ONLY: "team.error.ownerOnly",
  MEMBER_NOT_FOUND: "team.error.gone",
  INVITE_NOT_FOUND: "team.error.gone",
  NOT_IN_ORG: "team.error.gone",
};

/**
 * No answer, or a server that broke off without saying why: it may have
 * happened, so nobody may say that nothing changed.
 */
export function teamErrorKey(err: unknown): MessageKey {
  if (!isApiError(err)) return "team.error.unknown";
  const known = REFUSED[err.serverCode ?? ""];
  if (known) return known;
  if (err.status === 429) return "team.error.tooMany";
  return err.isOffline || err.status === 0 || err.status >= 500
    ? "team.error.unknown"
    : "team.error.failed";
}

/** The form's own check; the server decides. */
export function looksLikeEmail(typed: string): boolean {
  return typed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed);
}
