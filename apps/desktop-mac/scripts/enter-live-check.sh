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
trap 'kill $server; pkill -f "$root/chrome"; sleep 1; rm -rf "$root"' EXIT
# Chrome is started as a program with a profile of its own: `open` waits for a
# first run that never ends on a fresh machine. A second start hands its page to
# the running one.
show() {
  if [ "$1" = "Google Chrome" ]; then
    "/Applications/$1.app/Contents/MacOS/$1" --user-data-dir="$root/chrome" --no-first-run \
      --no-default-browser-check --use-mock-keychain "$2" >/dev/null 2>&1 &
    sleep 1
    limit 10 osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $(target "$1")) to true"
  else
    limit 30 open -a "$1" "$2"
  fi
}
target() {
  if [ "$1" = "Google Chrome" ]; then pgrep -f "MacOS/$1 --user-data-dir=$root/chrome" | head -1; else pgrep -x "$1" | head -1; fi
}
sleep 1
failed=0
for browser in "Google Chrome" "Safari"; do
  [ -d "/Applications/$browser.app" ] || { echo "$browser: not installed"; continue; }
  echo "opening $browser"
  show "$browser" "http://localhost:8765/?p=text"
  sleep 8
  for page in text password number tel placeholder format submit iframe srcdoc box-input box-key box-keycode box-slow; do
    show "$browser" "http://localhost:8765/?p=$page&n=$RANDOM"
    sleep 2
    pid=$(target "$browser")
    out=$(perl -e 'alarm shift; exec @ARGV' 20 "$bin" --enter-live-check "$pid" $code 2>&1)
    status=$?
    got=$(echo "$out" | sed -n 's/.*|v=\([0-9-]*\)|.*/\1/p' | tr -d '-')
    host=localhost
    [ "$page" = iframe ] && host=127.0.0.1
    # The field's own page, and every digit there; "unsure" only where the page
    # moves on by itself, or where a number field may hide the first zero.
    if [ $status -eq 0 ] && [ "$got" = "$code" ] && [[ "$out" == *"host=$host "* ]] &&
      { [[ "$out" == all* ]] || { [[ "$page" =~ ^(submit|number)$ ]] && [[ "$out" == unsure* ]]; }; }; then
      echo "ok   $browser/$page: $out"
    else
      echo "FAIL $browser/$page (exit $status, pid ${pid:-none}): $out"
      failed=1
    fi
  done
done
exit $failed
