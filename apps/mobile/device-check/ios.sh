set -u
APP=/tmp/dd/Build/Products/Debug-iphonesimulator/App.app
ID=$(xcrun simctl list devices available | grep -E "iPhone 1[67]( Pro)? \(" | tail -1 | grep -oE "[0-9A-F-]{36}"); xcrun simctl list devices available | grep "$ID"
xcrun simctl boot "$ID"; xcrun simctl bootstatus "$ID" -b >/dev/null
xcrun simctl install "$ID" "$APP"; mkdir -p /tmp/shots
IN=$(xcrun simctl get_app_container "$ID" ai.klorn.app app); ls "$IN/public" | head -20
xcrun simctl launch "$ID" ai.klorn.app; sleep 25
go() { # name lang scenario act show
  xcrun simctl terminate "$ID" ai.klorn.app >/dev/null 2>&1
  echo "window.__STATE={lang:'$2',scenario:'$3',act:'$4',show:'$5'}" > "$IN/public/device-state.js"
  if [ "$2" = ko ]; then L="(ko)"; R=ko_KR; else L="(en)"; R=en_US; fi
  xcrun simctl launch "$ID" ai.klorn.app -AppleLanguages "$L" -AppleLocale $R >/dev/null
  sleep 15; xcrun simctl io "$ID" screenshot "/tmp/shots/ios-$2-$1.png" >/dev/null 2>&1; echo "RESULT $2-$1"
}
go 0-lockoff ko default lockoff ""; rm -f /tmp/shots/ios-ko-0-lockoff.png
snap() { xcrun simctl io "$ID" screenshot "/tmp/shots/ios-$1.png" >/dev/null 2>&1; echo "RESULT $1"; }
for l in ko en; do
  go bar-1-home $l customerReplies scroll ""
  go bar-2-settings $l default settings ""
  xcrun simctl ui "$ID" appearance dark; go bar-3-dark $l customerReplies scroll ""; xcrun simctl ui "$ID" appearance light
  xcrun simctl ui "$ID" content_size accessibility-extra-large; go bar-4-large $l customerReplies scroll ""
  go held-5-large $l heldSend held ""; xcrun simctl ui "$ID" content_size large
  go held-1-sheet $l heldSend held ""
  go held-2-bar $l heldSend heldBar ""
  # Away for longer than the hold, then back: the app asks at once.
  xcrun simctl launch "$ID" com.apple.Preferences >/dev/null; sleep 45
  xcrun simctl launch "$ID" ai.klorn.app >/dev/null; for n in 1 2 3 4; do sleep 1; snap "$l-held-3-back-$n"; done
  xcrun simctl ui "$ID" appearance dark; go held-4-dark $l heldSend heldBar ""; xcrun simctl ui "$ID" appearance light
done
python3 -m venv /tmp/v && /tmp/v/bin/pip install -q pillow && /tmp/v/bin/python device-check/print.py /tmp/shots
