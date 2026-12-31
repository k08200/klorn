# Read by two.sh after its set-up (PART=browsers): ten switches while real browsers and kept connections read and write.
mkdir -p /tmp/pp && (cd /tmp/pp && npm init -y >/dev/null && npm i --ignore-scripts puppeteer-core@24 >/dev/null 2>&1) || { echo "FAIL puppeteer"; exit 1; }
q "create table trial_hits(key text); create function trial_hit() returns trigger language plpgsql as \$\$ begin insert into trial_hits values (new.key); return new; end \$\$; create trigger trial_hit after insert or update on \"Memory\" for each row execute function trial_hit()" >/dev/null
SPKI=$(openssl s_client -connect localhost:443 -servername localhost </dev/null 2>/dev/null | openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64); google-chrome --version
cd /tmp; node $T/chrome.mjs h2 8 /tmp/h2.json /tmp/stopb "$SPKI" & P1=$!; node $T/chrome.mjs h3 4 /tmp/h3.json /tmp/stopb "$SPKI" & P2=$!; node $T/kept.mjs 12 /tmp/h1.json /tmp/stopb & P3=$!; cd /opt/klorn
for i in $(seq 60); do [ -e /tmp/h2.json.ready ] && [ -e /tmp/h3.json.ready ] && break; sleep 1; done; t "browsers are there" [ -e /tmp/h2.json.ready -a -e /tmp/h3.json.ready ]; sleep 5
: > /tmp/times; (docker logs -f --since 1s klorn-caddy-1 2>&1 | grep --line-buffered -iE 'adapted|load complete|servers shutting' | while read -r l; do date +%s%3N >> /tmp/reloads; done) & P4=$!
for i in $(seq 10); do [ $((i % 2)) = 1 ] && V=$B || V=$A; $W to $V > /tmp/o 2>&1; r=$?; grep -oE '^[0-9:.]+ (LIVE|DONE)|SWITCHED.*' /tmp/o | tr '\n' ' ' | sed "s/^/   $i: /"; echo; [ $r = 0 ] || { no "switch $i"; sed 's/^/   /' /tmp/o; }
 x=$(sed -nE 's/^([0-9:]+)\.([0-9]{3}) LIVE.*/\1.\2/p' /tmp/o); [ -n "$x" ] && echo "$(date -u -d "$x" +%s%3N) ${V:0:1}" >> /tmp/times; grep -oE "^[0-9:]+ STARTED" /tmp/o | sed "s/^/      the waiting one was made anew at /"; sleep 25; done
touch /tmp/stopb; wait $P1; r1=$?; wait $P2; r2=$?; wait $P3; kill $P4 2>/dev/null; t "browsers ended well" [ "$r1$r2" = 00 ]
q "select key||'|'||count(*) from trial_hits group by key" > /tmp/hits; echo "   rows written: $(q 'select count(*) from trial_hits')"
node $T/count.mjs /tmp/hits /tmp/times /tmp/h2.json /tmp/h3.json /tmp/h1.json || bad=1
echo "=== END bad=$bad"; exit $bad
