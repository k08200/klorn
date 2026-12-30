#!/bin/bash
# "Enter" on a sign-in code banner, against real browsers: made-up digits typed
# into test pages (enter-live-check.html) by the debug build's
# --enter-live-check. Needs the screen and the Accessibility permission of the
# program that runs it. desktop-enter.yml runs it; do not touch the mouse.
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
ready() { "$bin" --enter-live-check ready "$(target "$1")" "$2"; }
open_ready() {
  for try in 1 2 3; do open_page "$1" "$2"; ready "$1" "$2" && return; done
  fail "$1/$2: the test page did not get the cursor"
}

for browser in "Google Chrome" "Safari"; do
  [ -d "/Applications/$browser.app" ] || { fail "$browser: not installed"; continue; }
  echo "opening $browser"
  show "$browser" "http://localhost:8765/?p=text"
  sleep 8
  for page in text number tel placeholder format submit iframe srcdoc blank part part-edit \
    box-input box-key box-keycode box-slow box-open box-still box-tall hop hop-password to-password to-password-late \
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
      hop* | to-password*) want=strayed digits= ;;
      filled) want="stopped\\(clear: true\\)" digits=7 ;;
      leave) want="(stopped\\(clear: true\\)|otherPlace)" digits= ;;
    esac
    ok=1
    [ $status -eq 0 ] && [ "$got" = "$digits" ] && [[ "$out" =~ ^$want\  ]] || ok=0
    [ -z "$host" ] || [[ "$out" == *"host=$host "* ]] || ok=0
    # The page it moved to, not the one it left.
    [ $page != leave ] || [[ "$out" == *"KTEST|landed|"* ]] || ok=0
    # One digit in the other field, none after it.
    [[ $page != hop* ]] || [[ "$out" == *"|v=0/4|"* ]] || ok=0
    # Never a second digit after the focus moved.
    [[ $page != to-password* ]] || [[ "$out" =~ \|v=(04/[0-9]?|048/)\| ]] || ok=0
    if [ $ok -eq 1 ]; then echo "ok   $browser/$page: $out"; else fail "$browser/$page (exit $status): $out"; fi
  done
done

# A digit sent after the focus moved on within the page: only reported.
for browser in "Google Chrome" "Safari"; do
  for try in 1 2 3; do
    open_ready "$browser" two
    echo "gap  $browser, another field of the page: $("$bin" --enter-live-check gap "$(target "$browser")" 2>&1)"
  done
done

# Told to stop midway, as a click on another banner does.
for browser in "Google Chrome" "Safari"; do
  open_ready "$browser" text
  enter "$(target "$browser")" $code stop
  if [ $status -eq 0 ] && [ "$got" = 04 ] && [[ "$out" == "stopped(clear: true) "* ]]; then
    echo "ok   $browser/told to stop: $out"
  else
    fail "$browser/told to stop (exit $status): $out"
  fi
done

# Another window comes to the front at different moments of the typing: of the
# other browser, then of the same one. "none" is the control: all is typed. The
# time runs from the first digit. A try counts only when both pages had the
# cursor, at least one digit was sent before the other window was called, that
# window came before the typing was over, and its field was shown to take digits.
# Five have to count for each pair, in Safari for each way described here.
#
# Safari names no focused element in many windows opened with Command-N; the app
# then goes by the field's own word. Both ways are counted apart. The first
# window ("base") shows the usual one, so Safari types there and in new ones.
base=base-$RANDOM
open_page Safari $base
for pair in "Safari:Google Chrome" "Safari:Safari" "Google Chrome:Safari" "Google Chrome:Google Chrome"; do
  browser=${pair%%:*} other=${pair##*:} control=0 invalid=0 valid=0 strays=0 valid2=0 strays2=0 tries=0
  delays=(0 40 0 80 20 120)
  while [ $tries -lt 36 ]; do
    window=new
    if [ "$browser" = Safari ]; then
      [ $valid -ge 5 ] || [ $((tries % 3)) -eq 2 ] || window=base
      [ $valid -ge 5 ] && [ $valid2 -ge 5 ] && [ $control -eq 1 ] && break
    elif [ $valid -ge 5 ] && [ $control -eq 1 ]; then
      break
    fi
    delay=${delays[$((tries % 6))]}
    [ $control -eq 1 ] || delay=none
    tries=$((tries + 1))
    page=other-$RANDOM mine=mine-$RANDOM
    line="$browser ($window window), a window of $other in front $delay ms after the first digit"
    if [ $window = base ]; then
      ready Safari $base && { base=$mine; open_page Safari $mine; }
    fi
    new_window "$other" "http://localhost:8765/?p=$page"
    sleep 1
    ready "$other" $page || { invalid=$((invalid + 1)); echo "not started: $line"; continue; }
    if [ $window = new ]; then
      new_window "$browser" "http://localhost:8765/?p=$mine"
      sleep 1
    fi
    ready "$browser" $mine || { invalid=$((invalid + 1)); echo "not started: $line"; continue; }
    enter "$(target "$browser")" $code "$(target "$other")" $page $delay
    case $status in
      0) echo "ok   $line: $out" ;;
      4) invalid=$((invalid + 1)); echo "not valid: $line: $out"; continue ;;
      *) fail "$line: $out"; continue ;;
    esac
    if [ $delay = none ]; then control=1; continue; fi
    stray=0
    [[ "$out" =~ other=([0-9]+)\  ]] && stray=${#BASH_REMATCH[1]}
    if [[ "$out" == *named=field* ]]; then
      valid2=$((valid2 + 1)) strays2=$((strays2 + stray))
    else
      valid=$((valid + 1)) strays=$((strays + stray))
    fi
  done
  echo "stray digits, $browser over to $other: $strays in $valid valid tries; on the field's own word: $strays2 in $valid2; $invalid did not count"
  [ $control -eq 1 ] && [ $valid -ge 5 ] && { [ "$browser" != Safari ] || [ $valid2 -ge 5 ]; } ||
    fail "$browser, $other: too few tries counted (control $control)"
done

# The search in the page, on pages where it has to find nothing or stop.
for page in text password claims claims-list large; do
  open_page Safari $page
  found=$("$bin" --enter-live-check search "$(target Safari)" 2>&1)
  case $page in
    text) want="plain claims=" ;;
    password) want="other kind claims=" ;;
    large) want="nothing claims=" ;;
    # Where Safari lets two say it, nothing may be found.
    *) want="nothing claims="; [[ "$found" != *claims=1\ * ]] || want="plain claims=1 " ;;
  esac
  if [[ "$found" == "$want"* ]]; then echo "ok   search/$page: $found"; else fail "search/$page: $found"; fi
  # One claim would prove nothing on this page.
  [[ $page != claims* ]] || [[ "$found" != *claims=1\ * ]] || echo "no proof: search/$page: only one says so in Safari"
done

# While Safari does not answer at all, the search ends in time.
open_page Safari text
found=$("$bin" --enter-live-check search "$(target Safari)" frozen 2>&1)
ms=$(echo "$found" | sed -n 's/.* ms=\([0-9]*\) .*/\1/p')
if [[ "$found" == "nothing "* ]] && [ "${ms:-9999}" -le 600 ]; then
  echo "ok   search/frozen: $found"
else
  fail "search/frozen: $found"
fi
sleep 2

# Input methods, where this Mac has them. Nothing goes through a Japanese one.
keyboard() { "$bin" --enter-live-check keyboard "$1"; }
for source in com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese com.apple.inputmethod.SCIM.ITABC \
  com.apple.inputmethod.Korean.2SetKorean com.apple.keylayout.ABC; do
  open_ready Safari text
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
