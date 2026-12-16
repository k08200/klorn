/**
 * Pin the Postgres session time zone to UTC via the connection URL.
 *
 * The Prisma schema has no `@db.Timestamptz` columns — every DateTime maps to a
 * timezone-naive `timestamp(3)`. Prisma client reads/writes are UTC-consistent,
 * but the raw-SQL `NOW()` / `CURRENT_TIMESTAMP` writes (email-candidate-intake,
 * email-attachments) cast a `timestamptz` into a naive timestamp using the DB
 * SESSION time zone — so a non-UTC session would silently store wall-clock-
 * shifted instants that Prisma later reads back as UTC. Pinning the session to
 * UTC removes that drift without a column-type migration.
 *
 * Implemented with the Postgres `options` connection parameter (supported by
 * Prisma for PostgreSQL). No-op when the URL is empty, not postgres, or already
 * sets `options=`/a timezone. NOTE: a transaction-mode pooler (PgBouncer) can
 * ignore startup options — verify `SHOW timezone` returns UTC in such a deploy.
 */
export function withUtcSessionTimeZone(url: string | undefined): string | undefined {
  if (!url) return url;
  if (!/^postgres(ql)?:\/\//i.test(url)) return url;
  if (/[?&]options=/i.test(url) || /[?&]timezone=/i.test(url)) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}options=${encodeURIComponent("-c timezone=UTC")}`;
}

/**
 * Per-process pool cap for Supabase's session pooler, so a deploy never runs
 * the pooler out of clients.
 *
 * Production reaches Postgres through Supavisor in session mode (port 5432):
 * every Prisma connection holds one pooler client, and the pooler allows 15
 * (`pool_size`). With no `connection_limit` Prisma opens up to its CPU-derived
 * default per process. A Render deploy runs the old and the new instance side
 * by side for a few seconds, and the new one's first queries (boot jobs and
 * schedulers) were refused with EMAXCONNSESSION, surfacing as
 * PrismaClientUnknownRequestError: Sentry NODE-34 (reminder scheduler,
 * 2026-12-06 05:52 UTC, release 3408f6a) and NODE-38 (GitHub purge,
 * 2026-12-15 06:55 UTC, release a6857cd), each two seconds after Supavisor
 * logged "max clients reached in session mode - max clients are limited to
 * pool_size: 15".
 *
 * 7 per process: old 7 + new 7 = 14, leaving one client for start.sh's
 * `prisma migrate` or the nightly backup's pg_dump. An explicit
 * `connection_limit` in the URL always wins. The transaction pooler (6543),
 * the direct host and every non-Supabase URL are left alone.
 */
export const SESSION_POOLER_CONNECTION_LIMIT = 7;

const SUPABASE_POOLER_HOST = /\.pooler\.supabase\.com$/i;
const SESSION_POOLER_PORT = "5432";

export function withSessionPoolerConnectionLimit(url: string | undefined): string | undefined {
  if (!url) return url;
  if (!/^postgres(ql)?:\/\//i.test(url)) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!SUPABASE_POOLER_HOST.test(parsed.hostname)) return url;
  if ((parsed.port || SESSION_POOLER_PORT) !== SESSION_POOLER_PORT) return url;
  if (/[?&]connection_limit=/i.test(url)) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}connection_limit=${SESSION_POOLER_CONNECTION_LIMIT}`;
}
