. "$(dirname "$0")/lib.sh"; H=$PWD/deploy/oracle; mkdir -p /etc/systemd/journald.conf.d; cp $H/klorn-journald.conf /etc/systemd/journald.conf.d/klorn.conf; systemctl restart systemd-journald
docker pull -q $PG >/dev/null
timedatectl set-ntp false; systemctl stop chrony chronyd systemd-timesyncd 2>/dev/null; T0=$(date +%s); M0=$(cut -d. -f1 /proc/uptime)
line(){ docker run --rm --log-driver journald --log-opt tag=klorn-api --entrypoint echo $PG "visit-$1 203.0.113.7" >/dev/null; journalctl --sync; }
see(){ journalctl CONTAINER_TAG=klorn-api --no-pager -o cat | grep -oE 'visit-[0-9]+' | tr '\n' ' '; }
files(){ grep -rlaE "visit-$1 " /var/log/journal /run/log/journal 2>/dev/null | wc -l; }
for d in 0 1 2 15 27 28 29 30 31 32; do date -s "@$((T0+d*86400+3600*(d>0)))" >/dev/null; line $d; sleep 2; echo "day $d: $(see)| files with visit-0: $(files 0)"; case $d in 28) k=$(see);; 30) g=$(see); f=$(files 0);; esac; done
date -s "@$((T0+$(cut -d. -f1 /proc/uptime)-M0))" >/dev/null; systemctl start chrony 2>/dev/null
t "still there on day 28" bash -c "[[ '$k' == *'visit-0 '* ]]"; t "gone on day 30" bash -c "[[ '$g' != *'visit-0 '* ]]"; t "gone from the files too" [ "$f" = 0 ]; t "day 2 still there on day 30" bash -c "[[ '$g' == *'visit-2 '* ]]"
exit $bad
