/**
 * The List-Unsubscribe headers of an Outlook mail, read lazily
 * (docs/design/mail-cleanup-actions.md, PR5, design §6), behind
 * LIST_UNSUBSCRIBE_ALL_PROVIDERS.
 *
 * The delta poll does not select headers (outlook-sync.ts), and reading them for
 * every synced message would double its Graph calls. So they are read for ONE mail,
 * only when it matters: the reader opens it, or an unsubscribe is asked for:
 *
 *   GET /me/messages/{id}?$select=internetMessageHeaders
 *   https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0
 *
 * The answer is cached: targets found go into the existing EmailMessage columns
 * (listUnsubscribeMailto / Url / OneClick), so the mail is never read again; a mail
 * with none, or a read that failed, is remembered in this process for a while
 * (NEGATIVE_TTL_MS / FAILURE_TTL_MS, bounded) so opening it again does not call
 * Graph again. Concurrent asks for one mail share one call.
 *
 * Never throws: a failed read leaves the row as it was (no unsubscribe offered),
 * logged with a fixed code. The header values are sender-controlled: each is read
 * within the same 8 KB budget as the IMAP header readers, parsed by the shared
 * parser, and NUL-stripped before Postgres sees it.
 */

import { listUnsubscribeAllOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { logDbFailure } from "../report-db-failure.js";
import { MAX_HEADER_BYTES } from "./imap-body.js";
import { parseListUnsubscribe } from "./list-unsubscribe.js";
import { resolveOutlookBearer } from "./outlook-token.js";
import { stripNul } from "./text-normalize.js";

const GRAPH_MESSAGES = "https://graph.microsoft.com/v1.0/me/messages/";
/** An unsubscribe has a user waiting on it. */
export const UNSUBSCRIBE_HEADERS_TIMEOUT_MS = 15_000;
/** Opening the reader must not wait long for an affordance. */
export const READER_HEADERS_TIMEOUT_MS = 3_000;
/** Graph's answer is headers only; anything larger is not read. */
const MAX_RESPONSE_BYTES = 512 * 1024;
/** Headers examined per message; a real one has a few dozen. */
const MAX_HEADERS = 500;
const NEGATIVE_TTL_MS = 6 * 60 * 60_000;
const FAILURE_TTL_MS = 5 * 60_000;
const MAX_REMEMBERED = 10_000;

/** The stored columns this reads and fills. */
export interface ListUnsubscribeRow {
  id: string;
  gmailId: string;
  linkedInboxAccountId: string | null;
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
  listUnsubscribeOneClick: boolean;
}

type HeaderRead =
  | { kind: "found"; mailto: string | null; url: string | null; oneClick: boolean }
  | { kind: "none" }
  | { kind: "failed"; code: string };

/** Mail ids read with no target (or whose read failed), until when. */
const remembered = new Map<string, number>();
const inFlight = new Map<string, Promise<HeaderRead>>();

export function resetOutlookListUnsubscribeCacheForTests(): void {
  remembered.clear();
  inFlight.clear();
}

function rememberedRecently(emailId: string, now: number): boolean {
  const until = remembered.get(emailId);
  if (until === undefined) return false;
  if (until > now) return true;
  remembered.delete(emailId);
  return false;
}

function remember(emailId: string, ttlMs: number): void {
  // Oldest first (insertion order): bounded without a timer.
  if (remembered.size >= MAX_REMEMBERED) {
    const oldest = remembered.keys().next().value;
    if (oldest !== undefined) remembered.delete(oldest);
  }
  remembered.set(emailId, Date.now() + ttlMs);
}

const hasTargets = (row: ListUnsubscribeRow) =>
  Boolean(row.listUnsubscribeMailto) || Boolean(row.listUnsubscribeUrl);

/** An Outlook row whose headers were never read: the only rows this ever calls Graph for. */
export function needsOutlookHeaders(row: ListUnsubscribeRow): boolean {
  return (
    typeof row.gmailId === "string" &&
    row.gmailId.startsWith("outlook:") &&
    typeof row.linkedInboxAccountId === "string" &&
    !hasTargets(row)
  );
}

interface GraphHeader {
  name?: unknown;
  value?: unknown;
}

/** The first header of this name, within the byte budget (an over-long one is dropped). */
function headerValue(headers: readonly GraphHeader[], name: string): string | null {
  for (const header of headers.slice(0, MAX_HEADERS)) {
    if (typeof header?.name !== "string" || header.name.toLowerCase() !== name) continue;
    if (typeof header.value !== "string" || header.value.length > MAX_HEADER_BYTES) return null;
    return header.value;
  }
  return null;
}

/** Parse Graph's answer. Exported for tests. */
export function listUnsubscribeFromGraphHeaders(body: unknown): HeaderRead {
  const headers = (body as { internetMessageHeaders?: unknown } | null)?.internetMessageHeaders;
  if (!Array.isArray(headers)) return { kind: "none" };
  const header = headerValue(headers, "list-unsubscribe");
  const parsed = parseListUnsubscribe(header, headerValue(headers, "list-unsubscribe-post"));
  if (parsed.mailto === null && parsed.url === null) return { kind: "none" };
  return {
    kind: "found",
    mailto: parsed.mailto === null ? null : stripNul(parsed.mailto),
    url: parsed.url === null ? null : stripNul(parsed.url),
    oneClick: parsed.oneClick,
  };
}

async function readGraphHeaders(
  userId: string,
  row: ListUnsubscribeRow & { linkedInboxAccountId: string },
  timeoutMs: number,
): Promise<HeaderRead> {
  const bearer = await resolveOutlookBearer(userId, row.linkedInboxAccountId);
  if (!bearer) return { kind: "failed", code: "not-connected" };
  // The stored id names this mailbox (outlook-sync.ts outlookStableId); anything
  // else is not a message of the account the bearer reads.
  const prefix = `outlook:${bearer.email}:`;
  const graphId = row.gmailId.startsWith(prefix) ? row.gmailId.slice(prefix.length) : "";
  // encodeURIComponent leaves "." alone, and a "." segment would become another path.
  if (!graphId || /^\.+$/.test(graphId)) return { kind: "failed", code: "foreign-id" };
  let res: Response;
  try {
    res = await fetch(
      `${GRAPH_MESSAGES}${encodeURIComponent(graphId)}?$select=internetMessageHeaders`,
      {
        headers: {
          authorization: `Bearer ${bearer.accessToken}`,
          Prefer: 'IdType="ImmutableId"',
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch {
    // A code only: a transport error's text can quote the request URL.
    return { kind: "failed", code: "request-error" };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { kind: "failed", code: `http-${res.status}` };
  }
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return { kind: "failed", code: "too-large" };
  }
  try {
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) return { kind: "failed", code: "too-large" };
    return listUnsubscribeFromGraphHeaders(JSON.parse(text));
  } catch {
    return { kind: "failed", code: "bad-response" };
  }
}

/** Store found targets on the row (scoped to its owner). Fail-soft: the answer is still used. */
async function cacheTargets(userId: string, emailId: string, found: HeaderRead): Promise<void> {
  if (found.kind !== "found") return;
  try {
    await prisma.emailMessage.updateMany({
      where: { id: emailId, userId },
      data: {
        listUnsubscribeMailto: found.mailto,
        listUnsubscribeUrl: found.url,
        listUnsubscribeOneClick: found.oneClick,
      },
    });
  } catch (err) {
    logDbFailure("[outlook-unsubscribe] header cache write failed", err, {
      ids: { userId, emailId },
    });
  }
}

async function readAndCache(
  userId: string,
  row: ListUnsubscribeRow & { linkedInboxAccountId: string },
  timeoutMs: number,
): Promise<HeaderRead> {
  const read = await readGraphHeaders(userId, row, timeoutMs);
  if (read.kind === "found") await cacheTargets(userId, row.id, read);
  else if (read.kind === "none") remember(row.id, NEGATIVE_TTL_MS);
  else {
    remember(row.id, FAILURE_TTL_MS);
    console.warn(`[outlook-unsubscribe] header read failed: ${read.code}`);
  }
  return read;
}

/**
 * The row with its List-Unsubscribe targets, reading an Outlook mail's headers
 * once if they were never read. Every other row (another provider, targets
 * already stored, remembered as having none, the flag closed to this user) comes
 * back as it was, with no call.
 */
export async function withLazyListUnsubscribe<T extends ListUnsubscribeRow>(
  userId: string,
  row: T,
  timeoutMs: number = UNSUBSCRIBE_HEADERS_TIMEOUT_MS,
): Promise<T> {
  if (!needsOutlookHeaders(row) || row.linkedInboxAccountId === null) return row;
  if (!listUnsubscribeAllOpenTo(userId)) return row;
  if (rememberedRecently(row.id, Date.now())) return row;
  const linked = { ...row, linkedInboxAccountId: row.linkedInboxAccountId };
  let pending = inFlight.get(row.id);
  if (!pending) {
    pending = readAndCache(userId, linked, timeoutMs).finally(() => inFlight.delete(row.id));
    inFlight.set(row.id, pending);
  }
  const read = await pending;
  if (read.kind !== "found") return row;
  return {
    ...row,
    listUnsubscribeMailto: read.mailto,
    listUnsubscribeUrl: read.url,
    listUnsubscribeOneClick: read.oneClick,
  };
}
