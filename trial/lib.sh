set -uo pipefail
OLD=9bc00058a912371831cf17111b58d0e8ec032db9; IMG=ghcr.io/k08200/klorn-api:prod-$OLD
PG=postgres:16@sha256:dd2bf3ce2dc83a81674cf7f217fcfd8a5009a4b325dda5b843bfee82a06cff6f
bad=0; ok(){ echo "PASS $*"; }; no(){ echo "FAIL $*"; bad=1; }; t(){ local n=$1; shift; if "$@"; then ok "$n"; else no "$n"; fi; }
envfile(){ cat <<X
DATABASE_URL=postgresql://postgres:postgres@pg:5432/$1
JWT_SECRET=$(openssl rand -hex 32)
TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)
GOOGLE_CLIENT_ID=boot-test.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=boot-test
GOOGLE_REDIRECT_URI=https://api.boot-test.invalid/api/auth/google/callback
WEB_URL=https://app.boot-test.invalid
CORS_ORIGINS=https://app.boot-test.invalid
NODE_ENV=production
PORT=3001
CLIENT_IP_SOURCE=x-forwarded-for
TRUSTED_PROXY_HOPS=1
JUDGE_V3_POLICY_VERSION=v3.5
ROLLOUT_COHORT_USER_IDS=82e753f2-3e5e-4b73-8473-2a6e7c649a3f
X
}
healthy(){ local s=$SECONDS; while [ $((SECONDS-s)) -lt ${2:-120} ]; do docker exec "$1" node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && return 0; [ "$(docker inspect -f '{{.State.Running}}' "$1")" = true ] || return 1; sleep 1; done; return 1; }
