#!/bin/sh
# Production start script.
# 1. Run prisma migrate deploy with cold-start retry (Neon free tier suspends
#    the compute after ~5 min idle, so the first connection on a fresh
#    container often fails before wake-up completes).
# 2. If the database was previously managed by `db push`, only baseline when
#    the live schema already matches the checked-in Prisma schema.
# 3. Exec the API server.
#
# Steps 1 and 2 are left out only when MIGRATIONS_CHECKED_FOR names the commit
# this image was built from: whoever starts it has compared the migrations with
# the database just before, and none was open. Give that value to one start,
# never write it into a settings file. Anything else (unset, another commit, an
# image without a commit) migrates as always.
set -e

cd "$(dirname "$0")/.."

# The migrate steps run while the previous instance of a deploy still holds
# its pool on Supabase's session pooler (15 clients: old 7 + new 7, see
# src/db-url.ts). Give them one connection, so they fit in the one client that
# math leaves, and hand the server its own URL back before exec. An explicit
# connection_limit in DATABASE_URL is left alone.
SERVER_DATABASE_URL="$DATABASE_URL"
if [ -n "$DATABASE_URL" ]; then
  case "$DATABASE_URL" in
    *connection_limit=*) ;;
    *\?*) DATABASE_URL="${DATABASE_URL}&connection_limit=1" ;;
    *) DATABASE_URL="${DATABASE_URL}?connection_limit=1" ;;
  esac
  export DATABASE_URL
fi

deploy_with_retry() {
  attempt=1
  max_attempts=6
  delay=2
  while [ $attempt -le $max_attempts ]; do
    if npx prisma migrate deploy; then
      return 0
    fi
    if [ $attempt -eq $max_attempts ]; then
      return 1
    fi
    echo "[start.sh] migrate deploy attempt $attempt/$max_attempts failed; retrying in ${delay}s..."
    sleep $delay
    delay=$((delay * 2))
    attempt=$((attempt + 1))
  done
}

schema_matches_with_retry() {
  attempt=1
  max_attempts=6
  delay=2
  while [ $attempt -le $max_attempts ]; do
    if npx prisma migrate diff \
      --from-url "$DATABASE_URL" \
      --to-schema-datamodel prisma/schema.prisma \
      --exit-code; then
      return 0
    else
      code=$?
      # Prisma --exit-code: 0 = empty diff, 1 = error, 2 = non-empty diff.
      if [ "$code" -eq 2 ]; then
        return 1
      fi
      if [ $attempt -eq $max_attempts ]; then
        return 2
      fi
      echo "[start.sh] migrate diff attempt $attempt/$max_attempts errored; retrying in ${delay}s..."
      sleep $delay
      delay=$((delay * 2))
      attempt=$((attempt + 1))
    fi
  done
  return 2
}

if [ -n "${MIGRATIONS_CHECKED_FOR:-}" ] && [ "$MIGRATIONS_CHECKED_FOR" = "${GIT_COMMIT_SHA:-}" ]; then
  echo "[start.sh] migrations were checked for this commit just before the start; not looking again."
elif ! deploy_with_retry; then
  echo "[start.sh] migrate deploy failed after retries; checking whether existing schema can be baselined..."

  if schema_matches_with_retry; then
    echo "[start.sh] live schema matches prisma/schema.prisma; baselining checked-in migrations..."
  else
    diff_code=$?
    if [ "$diff_code" -eq 1 ]; then
      echo "[start.sh] live database schema differs from prisma/schema.prisma; refusing to baseline."
      exit 1
    fi
    echo "[start.sh] migrate diff failed after retries; refusing to baseline without schema proof."
    exit 1
  fi

  for migration in prisma/migrations/*/; do
    name=$(basename "$migration")
    npx prisma migrate resolve --applied "$name" 2>/dev/null || true
  done
  echo "[start.sh] retrying migrate deploy..."
  deploy_with_retry || exit 1
fi

DATABASE_URL="$SERVER_DATABASE_URL"
export DATABASE_URL
# The production image brings the compiled form of its own files along
# (Dockerfile.api). Without it, or when it does not fit, Node compiles as always.
if [ -d .compile-cache ] && [ -f scripts/compile-cache.mjs ]; then
  exec node --import ./scripts/compile-cache.mjs dist/index.js
fi
exec node dist/index.js
