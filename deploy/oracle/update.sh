#!/usr/bin/env bash
# Pin and apply the production API image. Run it by hand only: the
# klorn-update.timer that could run it every 5 minutes stays off, because this
# script also starts an API that was stopped by hand.
#
# The VM never runs the moving `prod` tag. With AUTO_UPDATE=on in .env, this
# reads the commit baked into the current `prod` image (GIT_COMMIT_SHA, set by
# .github/workflows/deploy-api-oracle.yml), and when it differs from
# API_IMAGE_TAG it writes the immutable `prod-<sha>` tag there and appends the
# change to releases.log. With AUTO_UPDATE=off it applies API_IMAGE_TAG as
# written, which is how a rollback stays put.
#
# `docker compose up -d` recreates a container only when its image or config
# changed, so a run with nothing new restarts nothing. A new image restarts the
# api container (about a minute while start.sh runs migrations). The old
# container stops before the new one starts, so this VM never overlaps itself.

set -euo pipefail
cd /opt/klorn

IMAGE=ghcr.io/k08200/klorn-api

# With two VMs an update goes to the one that waits; this script would stop the live one.
if [ -f sides ]; then
  echo "[klorn-update] two VMs: use switch.sh (docs/deploy/oracle-two-vms.md). Nothing done." >&2
  exit 1
fi

for f in .env api.env; do
  if [ ! -f "$f" ]; then
    echo "[klorn-update] /opt/klorn/$f missing (docs/deploy/oracle-cloud.md, step 5)." >&2
    exit 1
  fi
done

# The last KEY=value line of .env, without surrounding whitespace.
setting() {
  grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- | tr -d '[:space:]' || true
}

current=$(setting API_IMAGE_TAG)
auto=$(setting AUTO_UPDATE)

if [ "$auto" != "off" ]; then
  docker pull --quiet "$IMAGE:prod" >/dev/null
  sha=$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$IMAGE:prod" \
    | sed -n 's/^GIT_COMMIT_SHA=//p')
  if ! printf '%s' "$sha" | grep -Eq '^[0-9a-f]{40}$'; then
    echo "[klorn-update] $IMAGE:prod carries no commit (GIT_COMMIT_SHA='$sha'); keeping ${current:-nothing}." >&2
    exit 1
  fi
  target="prod-$sha"
  if [ "$target" != "$current" ]; then
    # The immutable tag must exist before .env names it.
    docker pull --quiet "$IMAGE:$target" >/dev/null
    if grep -qE '^API_IMAGE_TAG=' .env; then
      sed -i "s|^API_IMAGE_TAG=.*|API_IMAGE_TAG=$target|" .env
    else
      echo "API_IMAGE_TAG=$target" >> .env
    fi
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ${current:-none} -> $target" >> releases.log
    echo "[klorn-update] pinned $target (was ${current:-none})"
    current="$target"
  fi
fi

if [ -z "$current" ]; then
  echo "[klorn-update] API_IMAGE_TAG is empty and AUTO_UPDATE=off: nothing to run." >&2
  exit 1
fi

docker compose pull --quiet
docker compose up -d --remove-orphans
# Old images: each unpacks to about 0.7 GB, layers shared, and the boot volume is 50 GB. Images in use
# are kept; a rollback target older than this is pulled again on demand.
docker image prune -af --filter "until=168h" >/dev/null
