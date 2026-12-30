set -e
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
sudo udevadm control --reload-rules && sudo udevadm trigger --name-match=kvm
SDK=$ANDROID_HOME/cmdline-tools/latest/bin; ADB=$ANDROID_HOME/platform-tools/adb
export ANDROID_AVD_HOME=$HOME/.android/avd; mkdir -p $ANDROID_AVD_HOME; sudo chmod 666 /dev/kvm
yes | $SDK/sdkmanager --licenses >/dev/null || true
LIST=$($SDK/sdkmanager --list 2>/dev/null | grep -oE 'system-images;android-[0-9.]+;google_apis;x86_64' | sort -Vu)
newest() { echo "$LIST" | grep -E "android-$1[.;]" | tail -1; }
# start <image> <gpu>: true when the system stays the same for a minute.
start() {
  $SDK/sdkmanager "emulator" "platform-tools" "$1" >/dev/null
  echo no | $SDK/avdmanager create avd -n t -k "$1" -d pixel_6 --force
  sed -i '/^disk.dataPartition.size/d' $ANDROID_AVD_HOME/t.avd/config.ini; echo 'disk.dataPartition.size=8G' >> $ANDROID_AVD_HOME/t.avd/config.ini
  nohup $ANDROID_HOME/emulator/emulator -avd t -partition-size 8192 -memory 6144 -cores 4 -no-window -no-audio -no-boot-anim -gpu "$2" -no-snapshot >/tmp/emu.log 2>&1 &
  timeout 300 $ADB wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done' || return 1
  local last= same=0 now
  for i in $(seq 1 15); do now=$($ADB shell pidof system_server 2>/dev/null | tr -d '\r' || true); if [ -n "$now" ] && [ "$now" = "$last" ]; then same=$((same+1)); else same=0; fi; last=$now; [ $same -ge 6 ] && return 0; sleep 10; done
  return 1
}
OK=
for try in "$(newest 37) software" "$(newest 36) swiftshader_indirect"; do
  set -- $try; echo "RESULT trying $1 with $2"
  if start "$1" "$2"; then OK=1; break; fi
  echo "RESULT not stable, before any app was installed: $1 with $2"; $ADB emu kill || true; sleep 8; pkill -9 qemu-system || true; sleep 3
done
[ -n "$OK" ] || { tail -40 /tmp/emu.log; exit 1; }
$ADB shell 'echo "RESULT android $(getprop ro.build.version.release) sdk $(getprop ro.build.version.sdk) $(dumpsys webviewupdate | grep -m1 "Current WebView package")"'
