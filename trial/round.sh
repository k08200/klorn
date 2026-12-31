# The whole trip a -> b -> a in one command, with users. Sourced by two.sh. Everything is made up but the versions.
G=/opt/klorn/round.sh; export HOLD_S=${HOLD_S:-15}
side(){ $W show | sed -n 's/^\([ab]\): .*role=live.*/\1/p'; }; idof(){ docker inspect -f '{{.Id}} {{.State.StartedAt}}' $1; }; run_(){ docker inspect -f '{{.State.Running}}' $1; }
last(){ tail -1 /tmp/o | cut -d' ' -f2-; }; ends(){ [[ "$(last)" == "$1"* ]]; }
home_ok(){ [ "$(side) $(run_ klornb-api-1) $(cat front/to)" = "a false api" ] && curl -s -m 5 http://localhost/api/health | grep -q "$1"; }
echo "=== R0. refusals"; for x in "" "go abc" "home" "x $A"; do run $G $x; t "refused: $x" [ $R = 1 ]; done; run $G home $A; t "home while a serves: nothing is done, not exit 0" [ $R = 2 -a "$(side)" = a ]
I=$(idof klorn-api-1); run env MIN_B_MB=99999999 $G go $A; t "too little memory on b: refused" [ $R = 1 -a "$(idof klorn-api-1)" = "$I" ]; run env MAX_USED=0 $G go $A; t "too many connections: refused" [ $R = 1 -a "$(idof klorn-api-1)" = "$I" ]
echo "=== R1. the same version, b was stopped before, with users"; docker stop -t 150 klornb-api-1 >/dev/null; I=$(idof klorn-api-1); start; run $G go $A; t "exit 0" [ $R = 0 ]; t "last line DONE" ends "DONE: a serves"; t "a serves, b is stopped" home_ok $A; t "a went on running, nothing was started again there" [ "$(idof klorn-api-1)" = "$I" ]; t "it looked before" grep -qE "^before: free memory a [0-9]+ MB, b [0-9]+ MB; connections in use [0-9]+$" /tmp/o; fin; t "no request failed for good" [ $? = 0 ]
NX=${NEXT:-$B}; echo "=== R2. the next version ${NX:0:9}, with users"; start; run $G go $NX; t "exit 0" [ $R = 0 ]; t "last line DONE" ends "DONE: a serves"; t "a serves it, b is stopped" home_ok $NX; fin; t "no request failed for good" [ $? = 0 ]
echo "=== R3. a version that does not start, with users"; I=$(idof klorn-api-1); start; run $G go $C; t "exit 1" [ $R = 1 ]; t "last line NOTHING" ends "NOTHING: a serves"; t "a was not touched" [ "$(idof klorn-api-1)" = "$I" ]; t "a serves, b is stopped" home_ok $NX; fin; t "no request failed for good" [ $? = 0 ]
echo "=== R4. the way home fails, with users"; sed -i 's/^API_START_ROLE=.*/API_START_ROLE=none/' api.env; V4=$([ $NX = $B ] && echo $A || echo $B); start; run $G go $V4; t "exit 3" [ $R = 3 ]; t "last line ON B" ends "ON B: b SERVES THE USERS"; t "b is live and runs" [ "$(side) $(run_ klornb-api-1) $(cat front/to)" = "b true $BIP" ]; curl -s -m 5 http://localhost/api/health | grep -q $V4; t "the users are served by b" [ $? = 0 ]
run $G go $V4; t "another trip is refused there" [ $R = 1 -a "$(side)" = b ]; run $G home $V4; t "home again, still broken: exit 3, users stay" [ $R = 3 -a "$(side)" = b ]
sed -i 's/^API_START_ROLE=.*/API_START_ROLE=standby/' api.env; run $G home $V4; t "mended: exit 0" [ $R = 0 ]; t "a serves, b is stopped" home_ok $V4; fin; t "no request failed for good" [ $? = 0 ]
echo "=== R5. a dies on the way home (the version starts on b only), with users"; cat > /tmp/shim-a <<'X'
#!/bin/bash
if [ "$1 $2" = "compose up" ] && [ "$PWD" = /opt/klorn ] && [[ "$*" == *force-recreate* ]]; then /usr/bin/docker "$@"; r=$?; /usr/bin/docker kill klorn-api-1 >/dev/null; exit $r; fi
exec /usr/bin/docker "$@"
X
chmod 755 /tmp/shim-a; mkdir -p /tmp/sa; cp /tmp/shim-a /tmp/sa/docker; start; run env PATH=/tmp/sa:$PATH $G go $NX; t "exit 3" [ $R = 3 ]; t "last line ON B" ends "ON B: b SERVES THE USERS"; run $G home $NX; t "then home: exit 0" [ $R = 0 ]; t "a serves, b is stopped" home_ok $NX; fin; t "no request failed for good" [ $? = 0 ]
echo "=== R6. the session is closed in the middle"; setsid bash -c "$G go $A > /tmp/o6 2>&1; echo \$? > /tmp/r6" & sleep 12; pkill -HUP -f "round.sh go" ; pkill -TERM -f "round.sh go"; for i in $(seq 150); do [ -s /tmp/r6 ] && break; sleep 2; done; tail -2 /tmp/o6 | sed 's/^/   /'; t "it goes on to its end" [ "$(cat /tmp/r6)" = 0 ]; t "a serves, b is stopped" home_ok $A
echo "=== R7. what a restart of a's container does afterwards"; docker restart -t 150 klorn-api-1 >/dev/null; healthy klorn-api-1 120; sleep 20; t "live again" [ "$(side)" = a ]
echo "=== R8. two trips at once"; (flock 7; sleep 8) 7>/opt/klorn/round.lock & sleep 1; run $G go $A; t "the second is refused" [ $R = 1 ]; t "it says so" ends "NOTHING: another trip"; wait $!
echo "=== BROKEN AND SENT AGAIN, in all: $(cat /tmp/load* | grep -c '"resent"') of $(cat /tmp/load* | grep -c '"path"') requests"
echo "=== END bad=$bad"; exit $bad
