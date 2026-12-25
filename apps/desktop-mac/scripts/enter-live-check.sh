#!/bin/bash
# "Enter" on a sign-in code banner, against real browsers: made-up digits typed
# into test pages (enter-live-check.html) by the debug build's
# --enter-live-check. Needs the screen and the Accessibility permission of the
# program that runs it. The Desktop workflow runs it; do not touch the mouse.
set -u
# macOS has no `timeout`: end a step that hangs, and say which one it was.
limit() { perl -e 'alarm shift; exec @ARGV' "$@" || echo "step ended with $?: ${*:2:3}" >&2; }
cd "$(dirname "$0")/.."
bin=$(limit 60 swift build --show-bin-path)/KlornMac
echo "binary: $bin"
code=048159
root=$(mktemp -d)
cp scripts/enter-live-check.html "$root/index.html"
python3 -m http.server 8765 --directory "$root" >/dev/null 2>&1 &
server=$!
trap 'kill $server; rm -rf "$root"' EXIT
sleep 1
failed=0
for browser in "Google Chrome" "Safari"; do
  [ -d "/Applications/$browser.app" ] || { echo "$browser: not installed"; continue; }
  args=()
  [ "$browser" = "Google Chrome" ] && args=(--args --no-first-run --no-default-browser-check)
  echo "opening $browser"
  limit 30 open -a "$browser" "http://localhost:8765/?p=text" ${args[@]+"${args[@]}"}
  sleep 8
  for page in text password number tel placeholder format submit iframe srcdoc box-input box-key box-keycode box-slow; do
    limit 15 open -a "$browser" "http://localhost:8765/?p=$page&n=$RANDOM"
    sleep 2
    pid=$(pgrep -x "$browser" | head -1)
    out=$(perl -e 'alarm shift; exec @ARGV' 20 "$bin" --enter-live-check "$pid" $code 2>&1)
    status=$?
    got=$(echo "$out" | sed -n 's/.*|v=\([0-9-]*\)|.*/\1/p' | tr -d '-')
    host=localhost
    [ "$page" = iframe ] && host=127.0.0.1
    # The field's own page, and every digit there; "unsure" only where the page moves on by itself.
    if [ $status -eq 0 ] && [ "$got" = "$code" ] && [[ "$out" == *"host=$host "* ]] &&
      { [[ "$out" == all* ]] || { [ "$page" = submit ] && [[ "$out" == unsure* ]]; }; }; then
      echo "ok   $browser/$page: $out"
    else
      echo "FAIL $browser/$page (exit $status, pid ${pid:-none}): $out"
      failed=1
    fi
  done
done
exit $failed
