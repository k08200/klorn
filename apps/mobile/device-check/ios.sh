set -x
APP=$(ls -d /tmp/dd/Build/Products/Debug-iphonesimulator/App.app); ls "$APP/PlugIns" || true
ID=$(xcrun simctl list devices available | grep -E "iPhone 1[67]( Pro)? \(" | tail -1 | grep -oE "[0-9A-F-]{36}"); xcrun simctl list devices available | grep "$ID"
xcrun simctl boot "$ID"; xcrun simctl bootstatus "$ID" -b >/dev/null
xcrun simctl install "$ID" "$APP" && xcrun simctl launch "$ID" ai.klorn.app
mkdir -p /tmp/shots; sleep 25; xcrun simctl terminate "$ID" ai.klorn.app
xcrun simctl launch "$ID" ai.klorn.app -AppleLanguages "(ko)" -AppleLocale ko_KR; sleep 5
set +x
for i in $(seq -w 1 36); do xcrun simctl io "$ID" screenshot /tmp/shots/$i.png >/dev/null 2>&1; sleep 2.2; done
set -x
xcrun simctl spawn "$ID" launchctl list | grep -i klorn
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -iE "^App|klorn" | head
python3 -m venv /tmp/v && /tmp/v/bin/pip install -q pillow && /tmp/v/bin/python device-check/sheet.py /tmp/shots
