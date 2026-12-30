# The phone must be online before anything is judged; says which step brought it up.
for i in 1 2 3 4 5 6; do
  if adb shell ping -c 1 -W 3 api.klorn.ai >/tmp/ping 2>&1; then echo "RESULT online after try $i"; exit 0; fi
  echo "RESULT offline, try $i: $(tail -1 /tmp/ping) | $(adb shell 'getprop net.dns1; ip route | head -2' | tr '\n' ' ')"
  adb shell 'svc wifi disable; svc data disable'; sleep 2; adb shell 'svc wifi enable; svc data enable'; sleep 8
done
exit 1
