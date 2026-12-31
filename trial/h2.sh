# Read by two.sh after its set-up. PART=reload: as it is now. PART=file: the front is a word in a file.
mkdir -p /tmp/pp && (cd /tmp/pp && npm init -y >/dev/null && npm i --ignore-scripts puppeteer-core@24 >/dev/null 2>&1) || { echo "FAIL puppeteer"; exit 1; }
q "create table trial_hits(key text); create function trial_hit() returns trigger language plpgsql as \$\$ begin insert into trial_hits values (new.key); return new; end \$\$; create trigger trial_hit after insert or update on \"Memory\" for each row execute function trial_hit()" >/dev/null
# a computer of its own for Chrome: what Docker does to this machine's network must not reach it
ip netns add user && ip link add u0 type veth peer name u1 && ip link set u1 netns user && ip addr add 10.200.0.1/24 dev u0 && ip link set u0 up && ip netns exec user sh -c 'ip link set lo up; ip addr add 10.200.0.2/24 dev u1; ip link set u1 up; ip route add default via 10.200.0.1'; mkdir -p /etc/netns/user; echo '127.0.0.1 localhost
10.200.0.1 klorn.internal' > /etc/netns/user/hosts; echo '127.0.0.1 klorn.internal' >> /etc/hosts
rss(){ awk '/VmRSS/{print int($2/1024)}' /proc/$(docker inspect -f '{{.State.Pid}}' klorn-caddy-1)/status; }; peak(){ awk '/VmHWM/{print int($2/1024)}' /proc/$(docker inspect -f '{{.State.Pid}}' klorn-caddy-1)/status; }
measure(){ docker restart klorn-caddy-1 >/dev/null; sleep 4; local a=$(rss); local c0=$(docker exec klorn-caddy-1 awk '{print $14+$15}' /proc/1/stat); local r=$(node $T/rate.mjs 50 60); local c1=$(docker exec klorn-caddy-1 awk '{print $14+$15}' /proc/1/stat); echo "   $1: 50 a second for 60 s: $r; Caddy's memory $a MB before, $(rss) after, peak $(peak); processor $(( (c1-c0) ))0 ms in 60 s"; }
measure "as it is now"
if [ $PART != reload ]; then
 mkdir -p front; chmod 755 front; printf api > front/to; chmod 644 front/to; cp $T/compose.front.yml .; sed -i 's/^COMPOSE_FILE=.*/&:compose.front.yml/' .env; cp $T/front3.sh front.sh; chmod 755 front.sh
 sed -i -E 's#^([[:space:]]*reverse_proxy[[:space:]]+)[^[:space:]]+#\1{file./etc/caddy/front/to}:3001#' Caddyfile; grep -n reverse_proxy Caddyfile
 docker compose up -d --no-deps caddy 2>&1 | tail -1; sleep 4; echo "   Caddy's own words for the address: $(docker exec klorn-caddy-1 caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile 2>/dev/null | grep -oE '"dial":"[^"]*"' | sort -u | tr '\n' ' ')"
 D=$(docker exec klorn-caddy-1 caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile 2>/dev/null | grep -oE '"dial":"[^"]*"' | sort -u); t "Caddy dials the word and port 3001, nothing behind it" [ "$D" = '"dial":"{file./etc/caddy/front/to}:3001"' ]
 curl -s -m 5 http://localhost/api/health | grep -q $A; t "the file names the front" [ $? = 0 ] || true; [ $bad = 0 ] || { docker logs klorn-caddy-1 2>&1 | tail -8 | cut -c1-300; exit 1; }
 echo "=== one switch of the front first"; cmt(){ docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $1 | sed -n 's/^GIT_COMMIT_SHA=//p'; }; KA=$(cmt klorn-api-1); KB=$(cmt klornb-api-1)
 ./front.sh $BIP:3001 $KB; t "the front goes to b" [ $? = 0 ]; curl -s -m 5 http://localhost/api/health | grep -q "$KB"; t "b answers the user" [ $? = 0 ]; ./front.sh api:3001 $KA; curl -s -m 5 http://localhost/api/health | grep -q "$KA"; t "and a again" [ $? = 0 ]; [ $bad = 0 ] || { docker logs klorn-caddy-1 2>&1 | tail -8 | cut -c1-300; exit 1; }
 measure "with the file"
 echo "=== bad words"; CS=$(docker inspect -f '{{.State.StartedAt}}' klorn-caddy-1)
 try(){ echo "   $1: read $(curl -sk -m 12 -o /dev/null -w '%{http_code} after %{time_total} s' -H "authorization: Bearer x" https://localhost/api/auth/me), write $(curl -sk -m 12 -o /dev/null -w '%{http_code} after %{time_total} s' -X POST -H 'content-type: application/json' -d '{}' https://localhost/api/memories)"; }
 word(){ printf "$1" > front/x; chmod 644 front/x; mv front/x front/to; }
 try "good word"; word ''; try "empty"; mv front/to front/away; try "missing"; word 'ap'; try "half written"; word 'nowhere'; try "unknown name"; word 'api\n'; try "a line end"; word 'api\r\n'; try "a Windows line end"; word 'api '; try "a space at the end"; word 'api'; try "good again"
 curl -s -m 5 http://localhost/api/health | grep -q $A; t "the next good word heals it" [ $? = 0 ]; t "Caddy was not restarted" [ "$(docker inspect -f '{{.State.StartedAt}}' klorn-caddy-1)" = "$CS" ]
fi
SPKI=$(openssl s_client -connect localhost:443 -servername klorn.internal </dev/null 2>/dev/null | openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64); google-chrome --version
side(){ $W show | sed -n 's/^\([ab]\): .*role=live.*/\1/p'; }; U="ip netns exec user"; now(){ date +%s%3N; }
load(){ rm -f /tmp/stopb /tmp/*.ready; : > /tmp/times; PS=; local k; cd /tmp; for k in "$@"; do case $k in h2) $U node $T/chrome.mjs h2 8 /tmp/h2.json /tmp/stopb "$SPKI" & ;; h3) $U node $T/chrome.mjs h3 4 /tmp/h3.json /tmp/stopb "$SPKI" & ;; same) node $T/chrome.mjs same 2 /tmp/same.json /tmp/stopb "$SPKI" & ;; h1) node $T/kept.mjs 12 /tmp/h1.json /tmp/stopb & ;; esac; PS="$PS $!"; done; cd /opt/klorn; for i in $(seq 60); do ls /tmp/${1}.json.ready >/dev/null 2>&1 && break; sleep 1; done; sleep 6; }
ended(){ local k p; touch /tmp/stopb; for p in $PS; do wait $p || no "a user program ended badly"; done; q "select key||'|'||count(*) from trial_hits group by key" > /tmp/hits; q "truncate trial_hits" >/dev/null; local f=; for k in "$@"; do f="$f /tmp/$k.json"; done; node $T/count.mjs /tmp/hits /tmp/times $f || bad=1; }
fifty(){ echo "=== fifty times only the front, $1 alone"; load $1; L1=$(side)
f=$([ $L1 = a ] && echo $BIP:3001 || echo api:3001); g=$([ $L1 = a ] && echo api:3001 || echo $BIP:3001); cm(){ docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $1 | sed -n 's/^GIT_COMMIT_SHA=//p'; }; CA=$(cm klorn-api-1); CB=$(cm klornb-api-1)
for i in $(seq 50); do [ $((i % 2)) = 1 ] && to=$f || to=$g; [ $to = api:3001 ] && V=$CA || V=$CB; n=$(now); ./front.sh $to $V > /tmp/o 2>&1 || { no "front $i"; cat /tmp/o; }; echo "$n ${V:0:1}" >> /tmp/times; sleep 2; done; ended $1; t "the users are where they were" [ "$(./front.sh show)" = "$g" ]; }
if [ $PART = fifty ]; then fifty h3; fifty h1; echo "=== END bad=$bad"; exit $bad; fi
echo "=== ten whole switches"; load h2 h3 same h1
for i in $(seq 10); do [ $((i % 2)) = 1 ] && V=$B || V=$A; $W to $V > /tmp/o 2>&1; r=$?; grep -oE 'SWITCHED.*' /tmp/o | sed "s/^/   $i: /"; [ $r = 0 ] || { no "switch $i"; sed 's/^/   /' /tmp/o; }
 x=$(sed -nE 's/^([0-9:]+)\.([0-9]{3}) LIVE.*/\1.\2/p' /tmp/o); [ -n "$x" ] && echo "$(date -u -d "$x" +%s%3N) ${V:0:1}" >> /tmp/times; sleep 12; done; ended h2 h3 h1 same
fifty h2
echo "=== the old side is stopped 60 s after the switch"; L1=$(side); node $T/slow.mjs 90 /tmp/slow.json & P=$!; sleep 5; s0=$SECONDS; $W to $A > /tmp/o 2>&1; t "switched" [ $? = 0 ]; echo "   switch done $((SECONDS-s0+5)) s after the upload began"; sleep 60; s1=$SECONDS; ./switch.sh stop-old | sed 's/^/   /'; echo "   stopping took $((SECONDS-s1)) s"; wait $P; echo "   $(cat /tmp/slow.json)"; t "the long upload was answered" grep -q '"status":201' /tmp/slow.json; t "and is there exactly once" [ "$(q "select count(*) from trial_hits where key='slow-upload'")" = 1 ]
echo "=== Caddy starts again"; X=$(./front.sh show); docker restart klorn-caddy-1 >/dev/null; sleep 4; t "the same front" [ "$(./front.sh show)" = "$X" ]; curl -s -m 5 http://localhost/api/health | grep -q '"status":"ok"'; t "users are served" [ $? = 0 ]; $W show | sed 's/^/   /'
echo "=== END bad=$bad"; exit $bad
