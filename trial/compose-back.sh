#!/bin/bash
# ON the VM as root: only the log driver goes back (old compose.yml), the version stays: compose-back.sh <sha256 of the old compose.yml>
# Restarts API and Caddy once. Check held mail first.
set -u; D=/opt/klorn; F=/root/next/compose.old.yml; [ "$(sha256sum $F | cut -d' ' -f1)" = "$1" ] || { echo "STOP: not the expected old compose.yml, nothing done"; exit 1; }
cp -p $D/compose.yml /root/next/compose.before-back.yml; install -m 0644 $F $D/compose.yml; s=$(date +%s); cd $D && docker compose up -d 2>&1 | tail -1
for i in $(seq 90); do docker exec klorn-api-1 node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && { echo "HEALTHY after $(( $(date +%s)-s )) s, log=$(docker inspect -f '{{.HostConfig.LogConfig.Type}}' klorn-api-1)"; exit 0; }; sleep 2; done; echo "NOT HEALTHY"; exit 1
