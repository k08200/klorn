#!/usr/bin/env bash
# Health of the Klorn API VM at a glance, including the one number that keeps
# it from being reclaimed as idle (docs/deploy/oracle-cloud.md, "Idle rule").
#
#   sudo /opt/klorn/status.sh
#
# Oracle may reclaim an Always Free instance when, over 7 days, ALL of these
# hold: CPU p95 < 20%, network < 20%, and (A1 shapes) memory < 20%. Klorn's
# network sits far below 20%. On A1 (aarch64) memory is the condition that
# must stay above it. On VM.Standard.E2.1.Micro (x86_64) memory does not
# count, so CPU p95 is the one to watch. The Console's Metrics tab is the
# authority; this script shows the same quantities measured on the box.

ARCH=$(uname -m)

set -uo pipefail
cd /opt/klorn 2>/dev/null || { echo "/opt/klorn missing: run bootstrap.sh first" >&2; exit 1; }

if [ "$ARCH" = "x86_64" ]; then
  echo "== Memory (E2.1.Micro: not part of the idle rule; keep swap use low)"
else
  echo "== Memory (keep above 20% of the box, the idle line, and below about 1.5 GB)"
fi
awk -v arch="$ARCH" '
  /^MemTotal:/     { total = $2 }
  /^MemAvailable:/ { avail = $2 }
  END {
    used = total - avail
    pct = 100 * used / total
    printf "   used %.0f MiB of %.0f MiB = %.1f%%", used / 1024, total / 1024, pct
    if (arch != "x86_64" && pct < 25) printf "   <-- WARNING: close to the 20%% idle line, see the guide"
    printf "\n"
  }' /proc/meminfo

echo "== CPU (5-second sample)"
read -r _ u1 n1 s1 i1 w1 x1 y1 z1 _ < /proc/stat
sleep 5
read -r _ u2 n2 s2 i2 w2 x2 y2 z2 _ < /proc/stat
busy=$(( (u2 + n2 + s2 + x2 + y2 + z2) - (u1 + n1 + s1 + x1 + y1 + z1) ))
idle=$(( (i2 + w2) - (i1 + w1) ))
awk -v b="$busy" -v i="$idle" -v arch="$ARCH" 'BEGIN {
  pct = (b + i) ? 100 * b / (b + i) : 0
  printf "   busy %.1f%%", pct
  if (arch == "x86_64") printf "   (E2.1.Micro: the 7-day p95 must stay above 20%%; the Console Metrics tab is the authority)"
  printf "\n"
}'

echo "== Disk"
df -h / | awk 'NR == 2 { printf "   %s used of %s (%s)\n", $3, $2, $5 }'

echo "== Release"
grep -E '^(API_IMAGE_TAG|AUTO_UPDATE|API_DOMAINS)=' .env 2>/dev/null | sed 's/^/   /'
tail -n 3 releases.log 2>/dev/null | sed 's/^/   /'

if [ -f api.soak.env ]; then
  echo "   mode: TEST (api.soak.env present: schedulers off, 2 database connections)"
else
  echo "   mode: LIVE (schedulers on)"
fi

echo "== Containers"
docker compose ps --format '   {{.Service}}: {{.State}} {{.Health}} ({{.Image}})'

echo "== API health (inside the VM)"
docker compose exec -T api node -e \
  "fetch('http://127.0.0.1:3001/api/health').then(r=>r.text()).then(t=>console.log('   '+t)).catch(e=>console.log('   unreachable: '+e.message))" \
  2>/dev/null || echo "   api container not running"

echo "== Last update runs"
journalctl -u klorn-update.service -n 5 --no-pager -o short-iso 2>/dev/null | sed 's/^/   /'
