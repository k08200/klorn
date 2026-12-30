set -e
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
sudo udevadm control --reload-rules && sudo udevadm trigger --name-match=kvm
SDK=$ANDROID_HOME/cmdline-tools/latest/bin
yes | $SDK/sdkmanager --licenses >/dev/null || true
IMG=$($SDK/sdkmanager --list 2>/dev/null | grep -oE 'system-images;android-[0-9.]+;google_apis;x86_64' | sort -Vu | tail -1); echo "RESULT image $IMG"
$SDK/sdkmanager "emulator" "platform-tools" "$IMG" >/dev/null
export ANDROID_AVD_HOME=$HOME/.android/avd; mkdir -p $ANDROID_AVD_HOME
echo no | $SDK/avdmanager create avd -n t -k "$IMG" -d pixel_6 --force
sed -i '/^disk.dataPartition.size/d' $ANDROID_AVD_HOME/t.avd/config.ini; echo 'disk.dataPartition.size=8G' >> $ANDROID_AVD_HOME/t.avd/config.ini
sudo chmod 666 /dev/kvm
nohup $ANDROID_HOME/emulator/emulator -avd t -partition-size 8192 -memory 6144 -cores 4 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot >/tmp/emu.log 2>&1 &
timeout 400 $ANDROID_HOME/platform-tools/adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done' || { tail -40 /tmp/emu.log; exit 1; }

$ANDROID_HOME/platform-tools/adb shell 'echo "RESULT android $(getprop ro.build.version.release) sdk $(getprop ro.build.version.sdk) webview $(dumpsys webviewupdate | grep -m1 "Current WebView package") $(df -h /data | tail -1)"'

# The newest image restarts its system once after the first start: wait for a system that stays the same for a minute.
ADB=$ANDROID_HOME/platform-tools/adb; last=; same=0
for i in $(seq 1 40); do now=$($ADB shell pidof system_server 2>/dev/null | tr -d '\r'); if [ -n "$now" ] && [ "$now" = "$last" ]; then same=$((same+1)); else echo "RESULT system_server ${last:-none} to ${now:-none}"; same=0; fi; last=$now; [ $same -ge 6 ] && break; sleep 10; done
$ADB shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'
$ADB logcat -d -b crash 2>/dev/null | tail -25 | cut -c1-220 | sed 's/^/RESULT before install /' || true
