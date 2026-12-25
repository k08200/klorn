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
      --no-default-browser-check --use-mock-keychain ${3:+"$3"} "$2" >/dev/null 2>&1 &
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
fail() { echo "FAIL $*"; failed=1; }
new_window() {
  if [ "$1" = "Google Chrome" ]; then
    show "$1" "$2" --new-window
  else
    limit 10 osascript -e "tell application \"System Events\"
      set frontmost of process \"$1\" to true
      delay 0.5
      keystroke \"n\" using command down
    end tell"
    sleep 1
    show "$1" "$2"
  fi
}
# Types into the page in front; sets out, got (the digits the page holds).
enter() {
  out=$(perl -e 'alarm shift; exec @ARGV' 30 "$bin" --enter-live-check "$@" 2>&1)
  status=$?
  got=$(echo "$out" | sed -n 's/.*|v=\([0-9-]*\)|.*/\1/p' | tr -d '-')
}
open_page() { show "$1" "http://localhost:8765/?p=$2&n=$RANDOM"; sleep 2; }
# The cursor has to be in the page before a check starts.
ready() { "$bin" --enter-live-check ready "$(target "$1")" "$2" || fail "$1/$2: the test page did not get the cursor"; }

for browser in "Google Chrome" "Safari"; do
  [ -d "/Applications/$browser.app" ] || { fail "$browser: not installed"; continue; }
  echo "opening $browser"
  show "$browser" "http://localhost:8765/?p=text"
  sleep 8
  for page in text number tel placeholder format submit iframe srcdoc blank part part-edit \
    box-input box-key box-keycode box-slow box-open box-still box-tall \
    password search textarea box-password data filled leave; do
    open_page "$browser" $page
    enter "$(target "$browser")" $code
    host=localhost
    [ $page = iframe ] && host=127.0.0.1
    # What the app has to say, and the digits the page has to hold.
    want=all digits=$code
    case $page in
      submit) want=unsure ;;                 # the page moves on by itself
      number) want="(all|unsure)" ;;         # it may hide the first zero
      password | search | textarea | box-password) want=otherKind digits= ;;
      data) want=unreadable digits= host= ;; # a frame without a site's address
      box-open | box-still) want="stopped\\(clear: true\\)" digits=0 ;; # never all in one box
      box-tall) want=unsure digits= ;;
      filled) want="stopped\\(clear: true\\)" digits=7 ;;
      leave) want="(stopped\\(clear: true\\)|otherPlace)" digits= ;;
    esac
    ok=1
    [ $status -eq 0 ] && [ "$got" = "$digits" ] && [[ "$out" =~ ^$want\  ]] || ok=0
    [ -z "$host" ] || [[ "$out" == *"host=$host "* ]] || ok=0
    # The page it moved to, not the one it left.
    [ $page != leave ] || [[ "$out" == *"KTEST|landed|"* ]] || ok=0
    if [ $ok -eq 1 ]; then echo "ok   $browser/$page: $out"; else fail "$browser/$page (exit $status): $out"; fi
  done
done

# A digit sent after the focus moved on within the page: only reported.
for browser in "Google Chrome" "Safari"; do
  for try in 1 2 3; do
    open_page "$browser" two
    ready "$browser" two
    echo "gap  $browser, another field of the page: $("$bin" --enter-live-check gap "$(target "$browser")" 2>&1)"
  done
done

# Told to stop midway, as a click on another banner does.
for browser in "Google Chrome" "Safari"; do
  open_page "$browser" text
  ready "$browser" text
  enter "$(target "$browser")" $code stop
  if [ $status -eq 0 ] && [ "$got" = 04 ] && [[ "$out" == "stopped(clear: true) "* ]]; then
    echo "ok   $browser/told to stop: $out"
  else
    fail "$browser/told to stop (exit $status): $out"
  fi
done

# Another window comes to the front at different moments of the typing: of the
# other browser, then of the same one. "none" is the control: all is typed. The
# closest call is a change just as a digit goes out, so 0 ms is tried most.
for pair in "Google Chrome:Safari" "Safari:Google Chrome" "Google Chrome:Google Chrome" "Safari:Safari"; do
  browser=${pair%%:*} other=${pair##*:} partial=0 runs=0 strays=0
  for delay in none 0 0 0 0 100 200 350; do
    page=other-$RANDOM
    new_window "$other" "http://localhost:8765/?p=$page"
    sleep 1
    ready "$other" $page
    new_window "$browser" "http://localhost:8765/?p=text&n=$RANDOM"
    sleep 1
    ready "$browser" text
    enter "$(target "$browser")" $code "$(target "$other")" $page $delay
    line="$browser, a window of $other in front after $delay ms: $out"
    if [ $status -eq 0 ]; then echo "ok   $line"; else fail "$line"; fi
    [[ "$out" =~ arrived=[0-9]{1,5}\  ]] && partial=1
    if [[ "$out" =~ other=([0-9]*)\ came=true ]]; then
      stray=${BASH_REMATCH[1]} runs=$((runs + 1)) strays=$((strays + ${#stray}))
    fi
  done
  echo "stray digits, $browser over to $other: $strays in $runs runs"
  # Else no change came while digits were going in, and this proved nothing.
  [ $partial -eq 1 ] || fail "$browser, $other: the focus never changed between two digits"
done

# Input methods, where this Mac has them. Nothing goes through a Japanese one.
keyboard() { "$bin" --enter-live-check keyboard "$1"; }
for source in com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese com.apple.inputmethod.SCIM.ITABC \
  com.apple.inputmethod.Korean.2SetKorean com.apple.keylayout.ABC; do
  open_page Safari text
  ready Safari text
  keyboard $source || { echo "skip $source: could not be switched on"; continue; }
  enter "$(target Safari)" $code
  want="stopped(clear: false)" digits=
  case $source in *Korean* | *keylayout*) want=all digits=$code ;; esac
  if [ $status -eq 0 ] && [ "$got" = "$digits" ] && [[ "$out" == "$want "* ]]; then
    echo "ok   $source: $out"
  else
    fail "$source (exit $status): $out"
  fi
done
exit $failed
