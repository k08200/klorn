#!/bin/bash
# Attended roll-forward, runs ON the VM as root in one systemd unit:
#   next2.sh <new sha> <old sha> <sha256 of the live compose.yml> <sha256 of the new one> [rollback-ok]
# Files expected in /root/next: compose.yml and the four klorn-journald/rsyslog/logs files of the new commit.
# Send counts (supervisor, 2026-12-25): a send that failed once under the old code must not be picked up twice.
#   ASK_WAIT = seconds to wait for /root/next.answer ("old") before the old version is started anyway.
# Settings: when /root/next/settings.txt is there, set_edit.py writes them into api.env between stop and start (one restart
# for both). Every way back puts the old api.env back first: the old version never starts with the new settings.
# Any migration the database does not have is refused, before the stop (/root/next/migrations.txt, the folder names
# of the new commit) and again from the image itself. "rollback-ok" = a migration is planned, and the founder agreed
# beforehand that a failed one may be marked rolled back.
set -u; umask 077
I=ghcr.io/k08200/klorn-api; N=$1; O=$2; NEW=prod-$N; OLD=prod-$O; HL=$3; HN=$4; RB=${5:-}; D=/opt/klorn; F=/root/next; T=$(date -u +%Y%m%dT%H%M%S)
M=20261224140000_brief_language
S=/root/next.status; : > $S; say(){ echo "$(date -u +%T) $*" | tee -a $S; }
stopnow(){ say "NOTHING DONE: $1"; exit 1; }
healthy(){ docker exec klorn-api-1 node -e "fetch('http://127.0.0.1:3001/api/health',{signal:AbortSignal.timeout(4000)}).then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$1'?0:1)).catch(()=>process.exit(1))" 2>/dev/null; }
# gives up at once when the container restarts or Prisma reports a failed migration
wait_for(){ local s=$(date +%s); while [ $(( $(date +%s)-s )) -lt $2 ]; do healthy $1 && return 0; [ "$(docker inspect -f '{{.RestartCount}}' klorn-api-1 2>/dev/null)" -gt 0 ] 2>/dev/null && return 1; docker logs klorn-api-1 2>&1 | grep -E "P3009|P3018" >/dev/null && return 1; sleep 3; done; return 1; }
# state of the migration: none | done | rolled-back | failed <columns there>
Q="const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{
const r=await p.\$queryRawUnsafe('select finished_at is not null f, rolled_back_at is not null b from _prisma_migrations where migration_name=\$1 order by started_at desc limit 1','$M');
const c=await p.\$queryRawUnsafe(\"select count(*)::int n from information_schema.columns where table_schema=current_schema() and column_name='language' and table_name in ('ThreadBrief','ContactDossier')\");
console.log(!r.length?'none':r[0].f?'done':r[0].b?'rolled-back':'failed '+c[0].n);await p.\$disconnect()})().catch(()=>{console.log('unknown');process.exit(1)})"
# compose reads api.env the way the API gets it (docker --env-file would keep quotes)
once(){ (cd $D && docker compose run --rm --no-deps -T -w /app/packages/api --entrypoint "$1" api "${@:2}" 2>/dev/null </dev/null); }
sql(){ echo "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.\$queryRawUnsafe(\"$1\").then(r=>{console.log(Number(r[0].n));return p.\$disconnect()}).catch(()=>{console.log('unknown');process.exit(1)})"; }
OUT="select count(*)::int n from \\\"ActionOutbox\\\" where \\\"toolName\\\"='send_email' and status::text"
QUEUED="$OUT='QUEUED' and attempts>0"; RUNNING="$OUT='IN_PROGRESS'"; HELD="select count(*)::int n from \\\"HeldSend\\\" where status::text in ('HELD','SENDING')"
live(){ docker exec -w /app/packages/api klorn-api-1 node -e "$(sql "$1")" 2>/dev/null | tail -1; }   # the API is running
off(){ once node -e "$(sql "$1")" | tail -1; }                                                      # the API is stopped
names(){ docker exec -w /app/packages/api klorn-api-1 node -e "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.\$queryRawUnsafe('select migration_name m from _prisma_migrations where finished_at is not null and rolled_back_at is null').then(r=>{console.log(r.map(x=>x.m).join('\n'));return p.\$disconnect()}).catch(()=>process.exit(1))" 2>/dev/null | sort -u; }
mem(){ echo "free $(free -m | awk '/^Mem/{print $7}') MB, swap used $(free -m | awk '/^Swap/{print $3}') MB, journald $(awk '/VmRSS/{print int($2/1024)}' /proc/$(pidof systemd-journald)/status) MB"; }
mig(){ once node -e "$Q" | tail -1; }
back(){ say "GOING BACK: $1"; docker stop -t 30 klorn-api-1 >/dev/null 2>&1; cp -p /root/env.bak-$T $D/.env; cp -p /root/compose.bak-$T $D/compose.yml; cp -p /root/api.env.bak-$T $D/api.env
  local c=$(off "$RUNNING"); say "sends in progress: ${c:-unknown}, waiting after the stop: ${AFTER:-not counted}"
  if [ "$c" != 0 ] || [ "${AFTER:-0}" != 0 ]; then
    rm -f /root/next.answer; say "ASK THE SUPERVISOR: the old version could send these again. Old version starts in ${ASK_WAIT:-600} s, or when /root/next.answer says old"
    local w=$(date +%s); while [ $(( $(date +%s)-w )) -lt ${ASK_WAIT:-600} ]; do [ "$(cat /root/next.answer 2>/dev/null)" = old ] && break; sleep 2; done; say "waited $(( $(date +%s)-w )) s, going on with the old version"
  fi
  local m=$(mig); say "migration: ${m:-unknown}"
  if [ "$m" = "failed 0" ]; then
    [ "$RB" = rollback-ok ] || { say "OLD VERSION CANNOT START: the failed migration needs --rolled-back and the founder's OK"; exit 1; }
    once npx prisma migrate resolve --rolled-back $M >/dev/null; say "after resolve: $(mig)"
  elif [ "${m%% *}" = failed ]; then say "STOP: part of the migration is there, look by hand"; exit 1; fi
  cd $D && docker compose up -d >/dev/null 2>&1; wait_for $O 240 && say "OLD VERSION HEALTHY" || say "OLD VERSION NOT HEALTHY"; exit 1; }
h(){ sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }
[[ $N =~ ^[0-9a-f]{40}$ && $O =~ ^[0-9a-f]{40}$ && $N != $O ]] || stopnow "bad commit"
[ -z "$RB" ] || [ "$RB" = rollback-ok ] || stopnow "unknown last word"
grep -q "^API_IMAGE_TAG=$OLD$" $D/.env || stopnow "running tag is not $OLD"
grep -q "^AUTO_UPDATE=off$" $D/.env || stopnow "AUTO_UPDATE is not off"
systemctl is-active -q klorn-update.timer && stopnow "update timer is on"
[ -e $D/api.soak.env ] && stopnow "test mode file present"
docker image inspect $I:$OLD >/dev/null 2>&1 || stopnow "old image missing"
healthy $O || stopnow "the old version is not healthy"
[ $(df --output=avail -m / | tail -1) -gt 6000 ] || stopnow "less than 6 GB free"
[ "$(h $D/compose.yml)" = "$HL" ] || stopnow "the live compose.yml is not the expected one"
[ "$(h $F/compose.yml)" = "$HN" ] || stopnow "the new compose.yml is not the expected one"
for f in klorn-journald.conf klorn-rsyslog.conf klorn-logs.service klorn-logs.timer; do [ -s $F/$f ] || stopnow "$f is missing"; done
names > $F/applied.txt; [ $(wc -l < $F/applied.txt) -gt 200 ] || stopnow "cannot read the applied migrations"
[ $(wc -l < $F/migrations.txt) -gt 200 ] || stopnow "migrations.txt is missing or short"
x=$(sort -u $F/migrations.txt | comm -13 $F/applied.txt - | tr '\n' ' '); [ -z "$x" ] || [ "$RB" = rollback-ok ] || stopnow "new migration: $x"
if [ -e $F/settings.txt ]; then x=$(python3 -I $F/set_edit.py $D/api.env $F/settings.txt check 2>&1) || stopnow "settings: $x"; say "settings: $(echo "$x" | tr '\n' ';')"; else say "no settings to change"; fi
rm -f $F/api.env.old $F/api.env.new.sha; cp -p $D/api.env /root/api.env.bak-$T && cp -p $D/api.env $F/api.env.old && cp -p $D/.env /root/env.bak-$T && cp -p $D/compose.yml /root/compose.bak-$T || stopnow "no copy of the settings"
# log rule: harmless for the running version, so before the stop
install -d -m 0700 /root/klorn-logs; find /root -maxdepth 1 -type f \( -name 'klorn-api-*.log.gz' -o -name 'klorn-api-*.log' \) -exec mv -n {} /root/klorn-logs/ \;
L=/root/klorn-logs/klorn-api-${O:0:8}-$T.log.gz; docker logs -t klorn-api-1 2>&1 | gzip > $L && gzip -t $L || stopnow "log not saved"
# the timer deletes by file date, so a copy gets the date of its oldest line
for f in /root/klorn-logs/*; do x=$(zcat -f "$f" 2>/dev/null | head -1 | grep -oE '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z') && touch -d "$x" "$f"; done
mkdir -p /etc/systemd/journald.conf.d; install -m 0644 $F/klorn-journald.conf /etc/systemd/journald.conf.d/klorn.conf; install -m 0644 $F/klorn-rsyslog.conf /etc/rsyslog.d/10-klorn.conf; install -m 0644 $F/klorn-logs.service $F/klorn-logs.timer /etc/systemd/system/
systemctl restart systemd-journald && systemctl try-restart rsyslog && systemctl daemon-reload && systemctl enable --now klorn-logs.timer >/dev/null 2>&1 || stopnow "log settings refused, API untouched"
say "before: $(mem)"
x=$(live "$HELD"); [ "$x" = 0 ] || stopnow "held mail: ${x:-unknown}"
x=$(live "$QUEUED"); [ "$x" = 0 ] || stopnow "failed sends waiting for another try: ${x:-unknown}. Move the update by up to an hour"
say "checks ok, log rule on, log saved $(stat -c %s $L) bytes, oldest line $(date -u -r $L +%FT%T)"
docker stop -t 30 klorn-api-1 >/dev/null || back "stop failed"
say "API STOPPED exit=$(docker inspect -f '{{.State.ExitCode}}' klorn-api-1)"; t=$(date +%s)
AFTER=$(off "$QUEUED"); say "failed sends waiting after the stop: ${AFTER:=unknown}"
timeout 600 docker pull -q $I:$NEW >/dev/null || back "pull failed or passed 10 minutes"
say "pull took $(( $(date +%s)-t )) s"
docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $I:$NEW | grep "^GIT_COMMIT_SHA=$N$" >/dev/null || back "wrong commit in the image"
docker run --rm --log-driver none --network none --entrypoint ls $I:$NEW -1 /app/packages/api/prisma/migrations 2>/dev/null | grep -E '^[0-9]{14}_' | sort -u > $F/image.txt; [ $(wc -l < $F/image.txt) -gt 200 ] || back "cannot read the migrations in the image"
x=$(comm -13 $F/applied.txt $F/image.txt | tr '\n' ' '); [ -z "$x" ] || [ "$RB" = rollback-ok ] || back "the image holds a new migration: $x"
sed -i "s/^API_IMAGE_TAG=.*/API_IMAGE_TAG=$NEW/" $D/.env; install -m 0644 $F/compose.yml $D/compose.yml
if [ -e $F/settings.txt ]; then python3 -I $F/set_edit.py $D/api.env $F/settings.txt on >/dev/null 2>&1 || back "settings not written"; h $D/api.env > $F/api.env.new.sha; say "settings written"; fi
cd $D && docker compose up -d >/dev/null 2>&1 || back "compose up failed"
wait_for $N 300 || { docker logs -t klorn-api-1 2>&1 | gzip > /root/klorn-logs/klorn-api-${N:0:8}-failed-$T.log.gz; back "new version exited (failed migration, crash) or not healthy in 5 min"; }
say "HEALTHY ${N:0:8} restarts=$(docker inspect -f '{{.RestartCount}}' klorn-api-1) log=$(docker inspect -f '{{.HostConfig.LogConfig.Type}}' klorn-api-1) migration=$(docker exec -w /app/packages/api klorn-api-1 node -e "$Q" 2>/dev/null | tail -1)"
if [ -e $F/settings.txt ]; then x=$(docker exec klorn-api-1 printenv | grep -cxFf $F/settings.txt); [ "$x" = "$(grep -c = $F/settings.txt)" ] && say "SETTINGS LIVE: $x" || say "REPORT: only ${x:-0} of $(grep -c = $F/settings.txt) settings are live"; fi
say "after: $(mem)"
[ "$AFTER" = 0 ] || say "REPORT: $AFTER failed send(s) were waiting when the new version started"
say DONE
