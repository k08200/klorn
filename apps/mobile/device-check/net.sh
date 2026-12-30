# The phone must be online before anything is judged. A real connection, not ping: the runner drops ping replies.
for i in $(seq 1 24); do
  if adb shell 'nc -w 4 api.klorn.ai 443 </dev/null' >/tmp/nc 2>&1; then echo "RESULT online after try $i"; exit 0; fi
  [ $((i % 6)) = 0 ] && echo "RESULT offline, try $i: $(tail -1 /tmp/nc)"
  [ $i = 12 ] && { adb shell 'svc wifi disable'; sleep 2; adb shell 'svc wifi enable'; }
  sleep 5
done
adb shell 'dumpsys connectivity | grep -m5 -iE "NetworkAgentInfo|VALIDATED"' | cut -c1-300; exit 1
