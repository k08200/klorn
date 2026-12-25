#!/bin/bash
# By hand, ON the VM as root, if next2.sh itself broke: manual-back-vm.sh <old sha> <sha256 of the old compose.yml>
# Needs /root/next/compose.old.yml (put there beforehand). Never touches api.env or the database.
set -u; umask 077; O=$1; D=/opt/klorn; F=/root/next/compose.old.yml
[[ $O =~ ^[0-9a-f]{40}$ ]] && [ "$(sha256sum $F | cut -d' ' -f1)" = "$2" ] || { echo "STOP: wrong commit or old compose.yml, nothing done"; exit 1; }
systemctl stop klorn-next 2>/dev/null; docker stop -t 30 klorn-api-1 >/dev/null 2>&1
install -m 0644 $F $D/compose.yml; sed -i "s/^API_IMAGE_TAG=.*/API_IMAGE_TAG=prod-$O/" $D/.env; cd $D && docker compose up -d 2>&1 | tail -1
for i in $(seq 60); do docker exec klorn-api-1 node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$O'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && { echo "$(date -u +%T) OLD VERSION HEALTHY"; exit 0; }
docker logs klorn-api-1 2>&1 | grep P3009 >/dev/null && { echo "FAILED MIGRATION blocks the start: --rolled-back needed"; exit 1; }; sleep 3; done; echo "STILL DOWN"; exit 1
