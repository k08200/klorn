/**
 * Reads a token endpoint request (step A7 PR 3, RFC 6749 §3.2, §4.1.3 and §6)
 * from the parsed form body. Pure: it checks only what the request says, so a
 * malformed request never touches a code or a token.
 *
 * Public clients only (token_endpoint_auth_methods_supported: ["none"]): a
 * request that carries a client credential is refused rather than having it
 * ignored, so a client that believes it is authenticating finds out.
 *
 * A refresh request's `scope` is not read. It could only narrow the answer, and
 * RFC 6749 §3.3 lets the server ignore it as long as the response states the
 * real scope, which ours always does. Refusing it would instead break a client
 * that repeats the scope it first asked for after the user allowed less.
 */

/** RFC 6749 §5.2, plus RFC 8707's invalid_target. */
export type TokenErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unsupported_grant_type"
  | "invalid_target";

export interface AuthorizationCodeRequest {
  readonly grantType: "authorization_code";
  readonly clientId: string;
  readonly code: string;
  readonly codeVerifier: string;
  /** Optional, as in OAuth 2.1 (PKCE binds the request); checked when present. */
  readonly redirectUri: string | null;
  readonly resource: string | null;
}

export interface RefreshTokenRequest {
  readonly grantType: "refresh_token";
  readonly clientId: string;
  readonly refreshToken: string;
  readonly resource: string | null;
}

export type TokenRequest = AuthorizationCodeRequest | RefreshTokenRequest;

export type ReadTokenRequest =
  | { readonly ok: true; readonly request: TokenRequest }
  | { readonly ok: false; readonly error: TokenErrorCode };

const MAX_PARAM_LENGTH = 2048;
const CLIENT_CREDENTIALS = ["client_secret", "client_assertion", "client_assertion_type"] as const;

type FormBody = Readonly<Record<string, unknown>>;

/** The parsed form, or null when the body is not one. */
export function readForm(body: unknown): FormBody | null {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as FormBody)
    : null;
}

/** Whether the form carries a client credential. An empty value counts as absent. */
export function hasClientCredentials(form: FormBody): boolean {
  return CLIENT_CREDENTIALS.some((name) => form[name] !== undefined && form[name] !== "");
}

/**
 * One parameter: its value, null when absent or empty (RFC 6749 §3.2: "sent
 * without a value MUST be treated as if they were omitted"), or undefined when
 * invalid (repeated, which the form parser hands over as an array, or too long).
 */
export function readParam(form: FormBody, name: string): string | null | undefined {
  const value = form[name];
  if (value === undefined || value === "") return null;
  return typeof value === "string" && value.length <= MAX_PARAM_LENGTH ? value : undefined;
}

const INVALID_REQUEST = { ok: false, error: "invalid_request" } as const;

function readCodeRequest(form: FormBody, clientId: string): ReadTokenRequest {
  const code = readParam(form, "code");
  const codeVerifier = readParam(form, "code_verifier");
  const redirectUri = readParam(form, "redirect_uri");
  const resource = readParam(form, "resource");
  if (!code || !codeVerifier || redirectUri === undefined || resource === undefined) {
    return INVALID_REQUEST;
  }
  return {
    ok: true,
    request: {
      grantType: "authorization_code",
      clientId,
      code,
      codeVerifier,
      redirectUri,
      resource,
    },
  };
}

function readRefreshRequest(form: FormBody, clientId: string): ReadTokenRequest {
  const refreshToken = readParam(form, "refresh_token");
  const resource = readParam(form, "resource");
  if (!refreshToken || resource === undefined) return INVALID_REQUEST;
  return { ok: true, request: { grantType: "refresh_token", clientId, refreshToken, resource } };
}

export function readTokenRequest(body: unknown): ReadTokenRequest {
  const form = readForm(body);
  if (!form) return INVALID_REQUEST;
  if (hasClientCredentials(form)) return { ok: false, error: "invalid_client" };
  const grantType = readParam(form, "grant_type");
  const clientId = readParam(form, "client_id");
  if (!grantType || !clientId) return INVALID_REQUEST;
  if (grantType === "authorization_code") return readCodeRequest(form, clientId);
  if (grantType === "refresh_token") return readRefreshRequest(form, clientId);
  return { ok: false, error: "unsupported_grant_type" };
}
