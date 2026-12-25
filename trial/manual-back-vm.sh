#!/bin/bash
# By hand, ON the VM as root, if next2.sh itself broke: manual-back-vm.sh <old sha> <sha256 of the old compose.yml> [force]
# Sends in progress: a running API gets 6 minutes to settle them. Otherwise it stops with ASK; "force" after the
# supervisor's word, or after 10 minutes without one.
# Needs /root/next/compose.old.yml (put there beforehand). Puts api.env back only while it is exactly what next2.sh wrote. Never touches the database.
set -u; umask 077; O=$1; D=/opt/klorn; F=/root/next/compose.old.yml
[[ $O =~ ^[0-9a-f]{40}$ ]] && [ "$(sha256sum $F | cut -d' ' -f1)" = "$2" ] || { echo "STOP: wrong commit or old compose.yml, nothing done"; exit 1; }
systemctl stop klorn-next 2>/dev/null; cd $D
cnt(){ API_IMAGE_TAG=prod-$O docker compose run --rm --no-deps -T -w /app/packages/api --entrypoint node api -e "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.\$queryRawUnsafe('select count(*)::int n from \"ActionOutbox\" where \"toolName\"=\$1 and status::text=\$2','send_email','IN_PROGRESS').then(r=>{console.log(Number(r[0].n));return p.\$disconnect()}).catch(()=>{console.log('unknown');process.exit(1)})" 2>/dev/null </dev/null | tail -1; }
if [ "${3:-}" != force ]; then c=$(cnt); echo "sends in progress: ${c:-unknown}"
  if [ "$c" != 0 ] && [ "$(docker inspect -f '{{.State.Health.Status}}' klorn-api-1 2>/dev/null)" = healthy ]; then echo "API still runs, waiting ${SETTLE:-360} s"; sleep ${SETTLE:-360}; c=$(cnt); echo "sends in progress: ${c:-unknown}"; fi
  [ "$c" = 0 ] || { echo "ASK THE SUPERVISOR: run again with force after their word or after 10 minutes"; exit 2; }; fi
docker stop -t 30 klorn-api-1 >/dev/null 2>&1
if [ -s /root/next/api.env.new.sha ] && [ -s /root/next/api.env.old ]; then if [ "$(sha256sum $D/api.env | cut -d' ' -f1)" = "$(cat /root/next/api.env.new.sha)" ]; then cp -p /root/next/api.env.old $D/api.env; echo "settings back"; else echo "REPORT: api.env was changed since the update, left as it is"; fi; fi
install -m 0644 $F $D/compose.yml; sed -i "s/^API_IMAGE_TAG=.*/API_IMAGE_TAG=prod-$O/" $D/.env; cd $D && docker compose up -d 2>&1 | tail -1
for i in $(seq 60); do docker exec klorn-api-1 node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$O'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && { echo "$(date -u +%T) OLD VERSION HEALTHY"; exit 0; }
docker logs klorn-api-1 2>&1 | grep P3009 >/dev/null && { echo "FAILED MIGRATION blocks the start: --rolled-back needed"; exit 1; }; sleep 3; done; echo "STILL DOWN"; exit 1
