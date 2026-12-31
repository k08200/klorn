# Two sides with their own folders, settings and compose projects on one throw-away machine. Everything is made up.
. "$(dirname "$0")/lib.sh"; HERE=$PWD; T=$HERE/trial; REPO=ghcr.io/k08200/klorn-api; BIP=10.77.0.2; W=/opt/klorn/sides.sh; K=CHAT_TURN_CACHE_ENABLED
A=7b52ea54acc03bc7dffefad71295a111258d799b; B=$(printf b%.0s {1..40}); C=$(printf c%.0s {1..40}); D=$(printf d%.0s {1..40})
docker pull -q $REPO:prod-$A && docker pull -q $PG && docker pull -q caddy:2.10-alpine && docker pull -q node:22-alpine || exit 1
as(){ mkdir -p /tmp/i$1; printf 'FROM %s\nENV GIT_COMMIT_SHA=%s\n%s\n' $REPO:prod-$A $2 "${3:-}" > /tmp/i$1/Dockerfile; docker build -q -t $REPO:prod-$2 /tmp/i$1 >/dev/null; }
mkdir -p /tmp/iC /tmp/iD/m; echo 'process.exit(3)' > /tmp/iC/x.js; printf "SET LOCAL lock_timeout = '5s';\nALTER TABLE \"User\" ADD COLUMN \"trialColumn\" INTEGER;\n" > /tmp/iD/m/migration.sql; BADM=20991231000000_trial_column
as B $B && as C $C 'COPY x.js /app/packages/api/dist/index.js' && as D $D "COPY m /app/packages/api/prisma/migrations/$BADM" || { echo "FAIL build"; exit 1; }
q(){ docker exec -i pg psql -U postgres -d klorn -At -c "$1"; }
ip addr add $BIP/32 dev lo
for p in klorn klornb; do docker network create ${p}_default --label com.docker.compose.network=default --label com.docker.compose.project=$p >/dev/null; done
docker run -d --name pg --network klorn_default -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=klorn $PG >/dev/null; docker run -d --name ai --network klorn_default -v $T/ai.mjs:/ai.mjs:ro node:22-alpine node /ai.mjs >/dev/null; docker network connect klornb_default pg; docker network connect klornb_default ai; sleep 6
for d in /opt/klorn /opt/klorn-b; do mkdir -p $d; cp deploy/oracle/{Caddyfile,compose.yml,compose.two.yml,front.sh,switch.sh,sides.sh,mend.sh,roles.py} $d/; chmod 755 $d/*.sh; done
cd /opt/klorn; umask 077
{ envfile klorn | sed 's#/klorn$#/klorn?pgbouncer=false\&connection_limit=10#'; printf 'RATE_LIMIT_ALLOW_IPS=172.16.0.0/12\nUNIFIED_HOME=true\nSHELL_V3=true\nOPENAI_COMPAT_BASE_URL=http://ai:8080/v1\nOPENAI_COMPAT_MODEL=trial\nPLAYGROUND_NO_KEY_DEMO_ENABLED=true\n%s=true\n' $K; } > api.env
printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\n' $A > .env; docker compose up -d >/dev/null 2>&1; healthy klorn-api-1 180 || { no "a starts without a role"; docker logs klorn-api-1 2>&1 | tail -5; exit 1; }
curl -s http://localhost/api/health >/dev/null; node $T/users.mjs || { no "test users"; exit 1; }; U0=$(node -p "JSON.parse(require('fs').readFileSync('/tmp/tokens.json'))[0].id")
echo "API_WARM_UP_USER_ID=$U0" >> api.env; sed -i '/^ROLLOUT_COHORT_USER_IDS=/d' api.env

echo "=== 1. the settings: a gets its role, b is a copy"
python3 -I roles.py check api.env .env; python3 -I roles.py first api.env .env; t "a: live, 6 connections, both files" [ "$(python3 -I roles.py check api.env .env | cut -d'|' -f1-3)" = "connections 6 | role live | compose files 2 " ]
cp -p api.env /opt/klorn-b/api.env; printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\nCOMPOSE_PROJECT_NAME=klornb\n' $A > /opt/klorn-b/.env; (cd /opt/klorn-b && python3 -I roles.py b api.env .env); t "b: standby" grep -qx API_START_ROLE=standby /opt/klorn-b/api.env
docker compose up -d >/dev/null 2>&1; t "a starts as live" healthy klorn-api-1 180; python3 -I roles.py after api.env .env; t "a's file says standby now" grep -qx API_START_ROLE=standby api.env; t "file still for root only" [ "$(stat -c %a api.env)" = 600 ]
(cd /opt/klorn-b && docker compose up -d --no-deps api >/dev/null 2>&1); t "b starts" healthy klornb-api-1 180
printf 'A_BOX=klorn-api-1\nA_AT=api:3001\nA_RUN=\nB_BOX=klornb-api-1\nB_AT=%s:3001\nB_DIR=/opt/klorn-b\nB_RUN="env LANG=C"\n' $BIP > sides; umask 022
$W show $K DATABASE_URL | tee /tmp/s | sed 's/^/   /'; t "one live, one waits" [ "$(grep -c 'role=live' /tmp/s) $(grep -c 'role=standby' /tmp/s)" = "1 1" ]; t "a secret is not shown" bash -c '! grep -q postgres /tmp/s && grep -q "DATABASE_URL=set, not a plain word" /tmp/s'
start(){ N=$((${N:-0}+1)); O=/tmp/load$N; S=/tmp/stop$N; node $T/load.mjs $O $S 6 & L=$!; sleep 4; }; fin(){ sleep 3; touch $S; wait $L; node $T/sum.mjs $O; }
run(){ local s=$SECONDS; "$@" > /tmp/o 2>&1; R=$?; sed 's/^/   /' /tmp/o; echo "   exit $R after $((SECONDS-s)) s"; }
is(){ # side commit value
 local x; x=$($W show $K | grep "^$1: "); [[ $x == "$1: ${2:0:9} running=true role=live $K=$3" ]]; }

echo "=== 2. an update, with users"; start; run $W to $B; t "exit 0" [ $R = 0 ]; t "b is live with the new version" is b $B true; fin; t "no request failed" [ $? = 0 ]
echo "=== 3. a switch on both sides, with users"; start; run $W set $K=false; t "exit 0" [ $R = 0 ]; $W show $K > /tmp/s; t "both containers have it" [ "$(grep -c "$K=false" /tmp/s)" = 2 ]; t "one live, one waits" [ "$(grep -c 'role=live' /tmp/s) $(grep -c 'role=standby' /tmp/s)" = "1 1" ]; t "same version on both" [ "$(grep -c bbbbbbbbb /tmp/s)" = 2 ]; fin; t "no request failed" [ $? = 0 ]
echo "=== 4. the way back to the version before, with users"; start; run $W to $A; t "exit 0" [ $R = 0 ]; t "b is live with the old version and the switch stays off" is b $A false; fin; t "no request failed" [ $? = 0 ]
echo "=== 5. refusals"; for x in "to abc" "set $K=5" "set API_START_ROLE=live" "set $K" "nonsense"; do run $W $x; t "refused: $x" [ $R = 1 ]; done; t "nothing has changed" is b $A false
echo "=== 6. the other side cannot be reached"; run $W to $A; t "a is live" is a $A false; cp sides /tmp/sides; sed -i 's/^B_RUN=.*/B_RUN=false/' sides; run $W set $K=true; t "exit 3: only on one" [ $R = 3 ]; t "a is live again and has it" [ "$($W show $K | grep -c "^a: ${A:0:9} running=true role=live $K=true")" = 1 ]; curl -s -m 5 http://localhost/api/health | grep -q $A; t "users are served" [ $? = 0 ]
cat /tmp/sides > sides; t "b still has the old one, and show says so" bash -c "$W show $K | grep -q '^b: .*$K=false'"; run $W set $K=true; t "repeated: both" [ $R = 0 ]
echo "=== 7. a version that does not start, with users"; start; X=$($W show | grep role=live); run $W to $C; t "exit 1" [ $R = 1 ]; t "the live one is untouched" [ "$($W show | grep role=live)" = "$X" ]; t "the broken one is stopped" [ "$($W show | grep -c 'running=false')" = 1 ]; fin; t "no request failed" [ $? = 0 ]
echo "=== 8. a migration fails, with users"; docker exec -d pg psql -U postgres -d klorn -c "set application_name='locker'; begin; lock table \"User\" in share mode; select pg_sleep(1200)"; sleep 2; curl -s -m 5 http://localhost/api/health >/dev/null
run $W to $D; t "exit 1" [ $R = 1 ]; t "it says that a migration failed" grep -q "a migration failed: P30" /tmp/o; q "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name='locker'" >/dev/null; X=$($W show | grep role=live | cut -c1)
[ $X = a ] && { LD=/opt/klorn; WD=/opt/klorn-b; } || { LD=/opt/klorn-b; WD=/opt/klorn; }
KLORN_DIR=$LD $LD/mend.sh > /tmp/o; r=$?; sed 's/^/   /' /tmp/o; t "seen from the live side" [ "$r $(cat /tmp/o)" = "1 FAILED $BADM" ]; KLORN_DIR=$WD $WD/mend.sh > /tmp/o; t "seen from the waiting side" [ "$(cat /tmp/o)" = "FAILED $BADM" ]
run env KLORN_DIR=$LD $LD/mend.sh back 20990101000000_other; t "another name is refused" [ $R = 1 ]; run env KLORN_DIR=$LD $LD/mend.sh back $BADM; t "taken away from the LIVE side, whose version does not know the migration" [ "$R $(cat /tmp/o)" = "0 none" ]
start; run $W to $D; t "the second try goes through" [ $R = 0 ]; t "the column is there" [ "$(q "select count(*) from information_schema.columns where column_name='trialColumn'")" = 1 ]; fin; t "no request failed" [ $? = 0 ]
q "update _prisma_migrations set finished_at=null where migration_name='$BADM'" >/dev/null; run env KLORN_DIR=$WD $WD/mend.sh back $BADM; t "and from the other side" [ $R = 0 ]; q "update _prisma_migrations set finished_at=now(), rolled_back_at=null where migration_name='$BADM'" >/dev/null
echo "=== 9. nobody is live any more"; X=$($W show | grep role=live | cut -c1); [ $X = a ] && docker kill klorn-api-1 >/dev/null || docker kill klornb-api-1 >/dev/null; $W show | sed 's/^/   /'; run $W to $A; t "exit 0" [ $R = 0 ]; t "one is live" [ "$($W show | grep -c role=live)" = 1 ]; curl -s -m 5 http://localhost/api/health | grep -q $A; t "users are served by the old version" [ $? = 0 ]
[ $bad = 0 ] || for c in klorn-api-1 klornb-api-1; do echo "   --- $c"; docker logs $c 2>&1 | grep -iE 'handover|migrat|error|warm' | tail -12 | cut -c1-220 | sed 's/^/   /'; done
echo "=== END bad=$bad"; exit $bad
