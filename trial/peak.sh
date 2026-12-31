# Read by two.sh after its set-up. PART=peak5|peak6: how many connections two REAL servers hold during a whole switch, before a pooler that takes 15
# and refuses the sixteenth at once, as ours does. PgBouncer in session mode stands in for it.
eval "$(grep "^side(){" "$T/two.sh")"; N=${PART#peak}; mkdir -p /tmp/pool; cat > /tmp/pool/Dockerfile <<D
FROM $PG
RUN apt-get update -qq && apt-get install -y -qq pgbouncer iproute2 >/dev/null
D
docker build -q -t pool /tmp/pool >/dev/null || { echo "FAIL pool image"; exit 1; }
printf '[databases]\nklorn = host=pg port=5432 dbname=klorn\n[pgbouncer]\nlisten_addr=0.0.0.0\nlisten_port=6432\nauth_type=any\nauth_file=/etc/pgbouncer/u\npool_mode=session\nmax_client_conn=15\ndefault_pool_size=15\nignore_startup_parameters=extra_float_digits,options\n' > /tmp/pool/p.ini; sed -i 's/^klorn = .*/& user=postgres password=postgres/' /tmp/pool/p.ini; echo '"postgres" "postgres"' > /tmp/pool/u; chmod 644 /tmp/pool/p.ini /tmp/pool/u; chmod 755 /tmp/pool
docker run -d --name pool --network klorn_default -v /tmp/pool/p.ini:/etc/pgbouncer/p.ini:ro -v /tmp/pool/u:/etc/pgbouncer/u:ro --user postgres pool pgbouncer /etc/pgbouncer/p.ini >/dev/null; docker network connect klornb_default pool; sleep 3
PPID0=$(docker inspect -f '{{.State.Pid}}' pool); [ "${PPID0:-0}" -gt 0 ] || { docker logs pool 2>&1 | tail -5; echo "FAIL pool"; exit 1; }
conns(){ nsenter -t $PPID0 -n ss -Htn state established '( sport = :6432 )' | wc -l; }; refused(){ docker logs pool 2>&1 | grep -c 'no more connections allowed'; }
watch(){ while [ ! -e /tmp/pstop ]; do echo "$(date +%s%3N) $(conns)"; sleep 0.1; done > $1; }
for d in /opt/klorn /opt/klorn-b; do sed -i -E "s#@pg:5432#@pool:6432#; s#connection_limit=[0-9]+#connection_limit=$N#" $d/api.env; done
sed -i 's/^API_START_ROLE=.*/API_START_ROLE=live/' api.env; docker compose up -d --no-deps --force-recreate api >/dev/null 2>&1; t "a runs through the pooler" healthy klorn-api-1 180; sed -i 's/^API_START_ROLE=.*/API_START_ROLE=standby/' api.env
(cd /opt/klorn-b && docker compose up -d --no-deps --force-recreate api >/dev/null 2>&1); t "b runs through the pooler" healthy klornb-api-1 180; for i in $(seq 75); do [ -n "$(side)" ] && break; sleep 2; done; run $W show; t "one live, one waits" [ "$(grep -c 'role=live' /tmp/o) $(grep -c 'role=standby' /tmp/o)" = "1 1" ]
python3 -c 'import json; print("\n".join(u["token"] for u in json.load(open("/tmp/tokens.json"))))' > /tmp/tok
heavy(){ node $T/six.mjs http://localhost /tmp/tok $1 worst; }
one(){ # name, commit, "dump" = a backup starts in the middle
 local f0=$(refused) h w d; rm -f /tmp/pstop; watch /tmp/pw & w=$!; start; heavy 75 > /tmp/heavy & h=$!; sleep 6
 [ "${3:-}" = dump ] && { (for i in $(seq 200); do docker logs $(box $(opp $X)) 2>&1 | grep -q handover && break; sleep 0.2; done; sleep 2; docker exec pool sh -c "PGPASSWORD=postgres pg_dump -h 127.0.0.1 -p 6432 -U postgres --schema=public klorn | (sleep 25; wc -c)" > /tmp/dumped 2>&1; echo "exit $?" >> /tmp/dumped) & d=$!; }
 run $W to $2; t "$1: exit 0" [ $R = 0 ]; wait $h ${d:-}; touch /tmp/pstop; wait $w; fin; t "$1: no request failed for good" [ $? = 0 ]; cat /tmp/heavy; [ "${3:-}" = dump ] && sed 's/^/   backup: /' /tmp/dumped
 echo "   $1: AT THE POOLER at most $(sort -k2n /tmp/pw | tail -1 | cut -d' ' -f2) of 15; refused by it: $(( $(refused) - f0 )); how often each number was seen: $(cut -d' ' -f2 /tmp/pw | sort -n | uniq -c | awk '{printf "%s:%s ", $2, $1}')"; }
echo "=== P1. a whole switch with load, $N connections a side"; X=$(side); one "a switch" $B; t "$B is live" [ "$(side)" = "$(opp $X)" ]
echo "=== P2. back, and a backup starts in the middle"; X=$(side); one "with a backup" $A dump; t "the backup went through" grep -q "exit 0" /tmp/dumped
echo "=== P3. what the sixteenth gets: all other places taken by strangers"; X=$(side); docker restart -t 150 $(box $X) >/dev/null; healthy $(box $X) 180; sleep 15; c=$(conns); f0=$(refused); echo "   open now: $c"
for i in $(seq $((15 - c))); do docker exec -d pool sh -c "PGPASSWORD=postgres psql -h 127.0.0.1 -p 6432 -U postgres klorn -c 'select pg_sleep(45)'"; done; sleep 3; echo "   with the strangers: $(conns)"; docker exec pool sh -c "PGPASSWORD=postgres psql -h 127.0.0.1 -p 6432 -U postgres klorn -c 'select 1'" 2>&1 | head -2 | sed 's/^/   a sixteenth is told: /'
heavy 30; echo "   refused by the pooler: $(( $(refused) - f0 ))"; docker logs --since 40s $(box $X) 2>&1 | grep -iE 'P2024|P2037|too many|no more conn|unknownrequest|initialization' | cut -c1-200 | sort | uniq -c | sort -rn | head -5; sleep 20; heavy 15 > /tmp/after; echo "   when the strangers are gone:"; cat /tmp/after
echo "=== END bad=$bad"; exit $bad
