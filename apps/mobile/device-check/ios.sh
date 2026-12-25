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
for l in ko en; do
  go 1-list $l customerReplies "" ""
  go 2-done $l customerReplies done ""
  go 3-undone $l customerReplies undone ""
  go 4-empty $l default "" ""
  go 5-server-error $l customerRepliesError "" ""
  go 6-save-error $l customerRepliesSaveError done ""
  go 7-offline-start $l offline "" ""
  go 8-offline-later $l customerReplies goOffline ""
  xcrun simctl ui "$ID" appearance dark; go 9-dark $l customerReplies "" center; xcrun simctl ui "$ID" appearance light
  xcrun simctl ui "$ID" content_size accessibility-extra-large; go 10-large-text $l customerReplies "" start; xcrun simctl ui "$ID" content_size large
done
# The real build against production, signed out: Apple shows only when the app has read the server's list.
xcrun simctl uninstall "$ID" ai.klorn.app; xcrun simctl install "$ID" /tmp/ddreal/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch "$ID" ai.klorn.app -AppleLanguages "(en)" -AppleLocale en_US; sleep 25; xcrun simctl io "$ID" screenshot /tmp/shots/iosreal-1-welcome.png
python3 -m venv /tmp/v && /tmp/v/bin/pip install -q pillow && /tmp/v/bin/python device-check/print.py /tmp/shots
