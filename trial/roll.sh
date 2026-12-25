. "$(dirname "$0")/lib.sh"; HERE=$PWD; M=20261224140000_brief_language; REPO=ghcr.io/k08200/klorn-api
MAIN=3d4fcd4ea776654cfe0b364c25091433a7ab8361; docker pull -q $IMG; docker pull -q $REPO:prod-$MAIN || { echo "no image for main $MAIN"; exit 1; }
# the real image of PR 2126 brought up to current main, built the way the deploy workflow does
git fetch -q origin pull/2126/head; P=$(git rev-parse FETCH_HEAD); git -c user.name=t -c user.email=t worktree add -q --detach /tmp/pr $MAIN; ( cd /tmp/pr && git -c user.name=t -c user.email=t merge -q --no-edit $P ) || { echo "FAIL 2126 does not merge into main"; exit 1; }
PRC=$(git -C /tmp/pr rev-parse HEAD); echo "main $MAIN, 2126 $P, merged $PRC"; git -C /tmp/pr diff --stat $OLD HEAD -- packages/api/prisma/migrations
s0=$SECONDS; docker build -q --build-arg GIT_COMMIT_SHA=$PRC -f /tmp/pr/Dockerfile.api -t t:good /tmp/pr || exit 1; echo "built in $((SECONDS-s0)) s"
mkdir -p /tmp/b; echo 'process.exit(3)' > /tmp/b/x.js; printf 'FROM t:good\nCOPY x.js /app/packages/api/dist/index.js\n' > /tmp/b/D2; docker build -q -f /tmp/b/D2 -t t:broken /tmp/b || exit 1
docker tag $REPO:prod-$MAIN t:main; printf 'FROM t:main\nCOPY x.js /app/packages/api/dist/index.js\n' > /tmp/b/D3; docker build -q -f /tmp/b/D3 -t t:brokenmain /tmp/b || exit 1
NEWC=$PRC
# "docker pull" is a stand-in: takes the image chosen in /tmp/pull, or fails, or hangs
REAL=$(command -v docker); mv $REAL $REAL.real; cat > $REAL <<X
#!/bin/bash
if [ "\$1" = pull ]; then case \$(cat /tmp/pull) in fail) sleep 1; exit 1;; hang) sleep 90; exit 1;; plain) exec $REAL.real tag t:main $REPO:prod-$MAIN;; brokenmain) exec $REAL.real tag t:brokenmain $REPO:prod-$MAIN;; *) exec $REAL.real tag t:\$(cat /tmp/pull) $REPO:prod-$PRC;; esac; fi
exec $REAL.real "\$@"
X
chmod +x $REAL; echo good > /tmp/pull
mkdir -p /opt/klorn /root/next; cp deploy/oracle/Caddyfile /opt/klorn/; git show $OLD:deploy/oracle/compose.yml > /root/next/compose.old.yml; cp deploy/oracle/compose.yml deploy/oracle/klorn-{journald,rsyslog}.conf deploy/oracle/klorn-logs.{service,timer} /root/next/
h(){ sha256sum $1 | cut -d' ' -f1; }; HL=$(h /root/next/compose.old.yml); HN=$(h /root/next/compose.yml); install -m 700 trial/next2.sh trial/manual-back-vm.sh trial/compose-back.sh trial/set_edit.py /root/next/
ml(){ git -C /tmp/pr ls-tree --name-only $1:packages/api/prisma/migrations | grep -E "^[0-9]{14}_" > /root/next/migrations.txt; }; ml $PRC
cd /opt/klorn; envfile klorn | sed 's/^DATABASE_URL=\(.*\)/DATABASE_URL="\1"/' > api.env; chmod 600 api.env; cp -p api.env /root/api.env.first; EN=$(h api.env)
docker network create klorn_default --label com.docker.compose.network=default --label com.docker.compose.project=klorn >/dev/null
docker run -d --name pg --network klorn_default -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=klorn $PG >/dev/null; sleep 6
q(){ docker exec -i pg psql -U postgres -d $1 -At -c "$2"; }
row(){ q klorn "set session_replication_role=replica; insert into \"ActionOutbox\"(id,\"pendingActionId\",\"userId\",\"toolName\",\"toolArgs\",\"idempotencyKey\",status,attempts,\"nextAttemptAt\",\"updatedAt\") values ('$1','$1','u','send_email','{}','$1','$2',$3,now()+interval '1 day',now())"; }
said(){ grep -q "$1" /root/next.status; }
cols(){ q klorn "select count(*) from information_schema.columns where column_name='language' and table_name in ('ThreadBrief','ContactDossier')"; }
reset(){ docker rm -f klorn-api-1 >/dev/null 2>&1; q postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('klorn','base') and pid<>pg_backend_pid()" >/dev/null; [ -n "$(q postgres "select 1 from pg_database where datname='base'")" ] && { q postgres "drop database klorn" >/dev/null; q postgres "create database klorn template base" >/dev/null; }
 rm -f /root/next/settings.txt; cp -p /root/api.env.first api.env; cp /root/next/compose.old.yml compose.yml; printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\n' $OLD > .env; docker compose up -d >/dev/null 2>&1; healthy klorn-api-1 150 || no "reset"; started=$(docker inspect -f '{{.State.StartedAt}}' klorn-api-1); }
go(){ rm -f /root/next.status; systemd-run --wait --collect --setenv=ASK_WAIT=8 --unit=klorn-next -q /root/next/next2.sh "$@"; local r=$?; sed 's/^/   /' /root/next.status; return $r; }
tag(){ grep -q "^API_IMAGE_TAG=prod-$1$" .env; }; drv(){ docker inspect -f '{{.HostConfig.LogConfig.Type}}' klorn-api-1; }; same(){ [ "$(docker inspect -f '{{.State.StartedAt}}' klorn-api-1)" = "$started" ]; }
lock(){ docker exec -d pg psql -U postgres -d klorn -c "begin; lock table \"ContactDossier\" in access share mode; select pg_sleep($1)"; }
reset; docker stop -t 30 klorn-api-1 >/dev/null; q postgres "create database base template klorn" >/dev/null; reset
echo "=== refusals: nothing may be stopped"
go $NEWC $NEWC $HL $HN; go $NEWC ${NEWC:0:39}0 $HL $HN; echo x >> compose.yml; go $NEWC $OLD $HL $HN; cp /root/next/compose.old.yml compose.yml; go $NEWC $OLD $HL 9bc00058a912371831cf17111b58d0e8ec032db9000000000000000000000000; go $NEWC $OLD $HL $HN yes; go $NEWC $OLD $HL $HN; t "a new migration is refused before the stop" said "NOTHING DONE: new migration: 20261224140000_brief_language"; sed -i s/off/on/ .env; go $NEWC $OLD $HL $HN; sed -i 's/=on$/=off/' .env
t "refusals leave the API running" same; t "refusals change no file" [ "$(h compose.yml)" = $HL ]
echo "=== good run"; go $NEWC $OLD $HL $HN rollback-ok; t "good run ends well" [ $? = 0 ]; t "migration done" said "migration=done"; t "old copy has the date of its oldest line" [ $(( $(date +%s)-$(stat -c %Y $(ls /root/klorn-logs/*gz | head -1)) )) -gt 5 ]; t "new tag" tag $NEWC; t "journald" [ "$(drv)" = journald ]; t "both columns" [ "$(cols)" = 2 ]; t "timer on" systemctl is-active -q klorn-logs.timer; t "log copy is in the cleaned folder" [ -n "$(ls /root/klorn-logs)" ]
echo "=== way back by hand after a good run"; /root/next/manual-back-vm.sh $OLD $HL; t "by hand: old version healthy" [ $? = 0 ]; t "old tag, old log driver" [ "$(drv)" = journald ]
echo "=== only the log driver goes back"; reset; go $NEWC $OLD $HL $HN rollback-ok; /root/next/compose-back.sh $HL; t "log driver only: healthy" [ $? = 0 ]; t "new version stays" tag $NEWC; t "still journald" [ "$(drv)" = journald ]
echo "=== without a migration (plain main)"; reset; ml $MAIN; echo plain > /tmp/pull; go $MAIN $OLD $HL $HN; t "plain main ends well" [ $? = 0 ]; t "no migration" said "migration=none"; t "no column" [ "$(cols)" = 0 ]; t "counts are numbers" said "waiting after the stop: 0"
/root/next/compose-back.sh $HL; t "plain main, log driver only: healthy" [ $? = 0 ]; t "plain main stays" tag $MAIN
/root/next/manual-back-vm.sh $OLD $HL; t "plain main, by hand: old version healthy" [ $? = 0 ]; t "old tag" tag $OLD
echo "=== plain main crashes"; reset; echo brokenmain > /tmp/pull; go $MAIN $OLD $HL $HN; t "went back" said "OLD VERSION HEALTHY"; t "old tag" tag $OLD; t "old driver" [ "$(drv)" = journald ]
echo "=== plain main, pull fails"; reset; echo fail > /tmp/pull; go $MAIN $OLD $HL $HN; t "went back" said "OLD VERSION HEALTHY"; echo plain > /tmp/pull
echo "=== a failed send waits before the stop"; reset; row w1 QUEUED 1; go $MAIN $OLD $HL $HN; t "nothing done" said "NOTHING DONE: failed sends"; t "API untouched" same
echo "=== a failed send appears after the stop"; reset; ( for i in $(seq 200); do said STOPPED && { row w2 QUEUED 1 >/dev/null; break; }; sleep 0.1; done ) & go $MAIN $OLD $HL $HN; wait $!; t "goes on with the new version" said "HEALTHY ${MAIN:0:8}"; t "reports the count" said "REPORT: 1"
echo "=== pull fails"; reset; ml $PRC; echo fail > /tmp/pull; go $NEWC $OLD $HL $HN rollback-ok; t "went back" said "OLD VERSION HEALTHY"; t "old version back" healthy klorn-api-1 5; t "old tag" tag $OLD; t "old driver" [ "$(drv)" = journald ]
echo "=== new version crashes after its migration"; reset; echo broken > /tmp/pull; go $NEWC $OLD $HL $HN rollback-ok; t "went back" said "OLD VERSION HEALTHY"; t "old version back on the migrated database" healthy klorn-api-1 5; t "old tag" tag $OLD; t "columns stay" [ "$(cols)" = 2 ]
echo "=== new version crashes while a send is in progress"; reset; echo broken > /tmp/pull; row w3 IN_PROGRESS 1; go $NEWC $OLD $HL $HN rollback-ok; t "asks first" said "ASK THE SUPERVISOR"; t "old version after the wait" said "OLD VERSION HEALTHY"
echo "=== by hand while a send is in progress"; reset; row w4 IN_PROGRESS 1; SETTLE=3 /root/next/manual-back-vm.sh $OLD $HL; t "stops with a question" [ $? = 2 ]; t "API left running" same; /root/next/manual-back-vm.sh $OLD $HL force; t "force goes back" [ $? = 0 ]
echo "=== migration fails, OK given"; reset; echo good > /tmp/pull; lock 60; go $NEWC $OLD $HL $HN rollback-ok; t "resolved" said "after resolve: rolled-back"; t "went back" said "OLD VERSION HEALTHY"; t "old version back after --rolled-back" healthy klorn-api-1 5; t "old tag" tag $OLD; t "no column left behind" [ "$(cols)" = 0 ]
echo "=== the image holds a migration the list did not show"; reset; echo good > /tmp/pull; ml $MAIN; go $NEWC $OLD $HL $HN; t "seen in the image" said "GOING BACK: the image holds a new migration"; t "went back" said "OLD VERSION HEALTHY"; t "old tag" tag $OLD; t "database untouched" [ "$(cols)" = 0 ]; ml $PRC
echo "=== script killed in the middle of the pull"; reset; echo hang > /tmp/pull; systemd-run --unit=klorn-next --collect -q /root/next/next2.sh $NEWC $OLD $HL $HN rollback-ok; for i in $(seq 40); do grep -q STOPPED /root/next.status && break; sleep 1; done; /root/next/manual-back-vm.sh $OLD $HL; t "by hand after a kill: old version healthy" [ $? = 0 ]
S(){ printf 'JUDGE_V3_POLICY_VERSION=v3.7\nQUOTE_REQUEST_MODEL_READ_ENABLED=cohort\nCUSTOMER_REPLY_CLOSED_LOG_ENABLED=cohort\nMAIL_SPAM_ACTIONS_ENABLED=cohort\n' > /root/next/settings.txt; }
pe(){ docker exec klorn-api-1 printenv $1; }; same_env(){ [ "$(h api.env)" = $EN ]; }
echo "=== settings: refused before the stop"; reset; ml $MAIN; echo plain > /tmp/pull; echo SENDER_BLOCK_ENABLED=cohort > /root/next/settings.txt; go $MAIN $OLD $HL $HN; t "refused" said "NOTHING DONE: settings"; t "API untouched" same; t "api.env untouched" same_env
S; echo SENDER_BLOCK_ENABLED=true >> api.env; go $MAIN $OLD $HL $HN; t "a forbidden switch in the file is refused" said "NOTHING DONE: settings"; t "API untouched" same
echo "=== settings: one restart for both"; reset; S; go $MAIN $OLD $HL $HN; t "ends well" [ $? = 0 ]; t "all four live" said "SETTINGS LIVE: 4"; t "policy version" [ "$(pe JUDGE_V3_POLICY_VERSION)" = v3.7 ]; t "spam" [ "$(pe MAIL_SPAM_ACTIONS_ENABLED)" = cohort ]; t "still root only" [ "$(stat -c %a:%U api.env)" = 600:root ]; t "one start only" [ "$(docker inspect -f '{{.RestartCount}}' klorn-api-1)" = 0 ]
/root/next/manual-back-vm.sh $OLD $HL; t "by hand: old version healthy" [ $? = 0 ]; t "by hand: settings back" same_env; t "old policy version" [ "$(pe JUDGE_V3_POLICY_VERSION)" = v3.5 ]; t "no spam switch" [ -z "$(pe MAIL_SPAM_ACTIONS_ENABLED)" ]
echo "=== settings: api.env changed after the update"; reset; S; go $MAIN $OLD $HL $HN; echo LATER=1 >> api.env; /root/next/manual-back-vm.sh $OLD $HL | tee /tmp/mb; t "old version healthy" grep -q "OLD VERSION HEALTHY" /tmp/mb; t "says so" grep -q "REPORT: api.env was changed" /tmp/mb; t "later change kept" grep -q LATER=1 api.env
echo "=== settings: new version crashes"; reset; S; echo brokenmain > /tmp/pull; go $MAIN $OLD $HL $HN; t "went back" said "OLD VERSION HEALTHY"; t "settings back" same_env; t "old policy version" [ "$(pe JUDGE_V3_POLICY_VERSION)" = v3.5 ]
echo "=== settings: pull fails"; reset; S; echo fail > /tmp/pull; go $MAIN $OLD $HL $HN; t "went back" said "OLD VERSION HEALTHY"; t "settings back" same_env
exit $bad
