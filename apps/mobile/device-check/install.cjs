// Installs the APK the way a person does: from Downloads, through Android's own installer.
const fs = require("fs"); const { execSync } = require("child_process"); fs.mkdirSync("/tmp/shots", { recursive: true });
const run = (c) => { try { return execSync(c, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 5e7 }).toString(); } catch (e) { return "ERR " + String(e.stderr || e).slice(0, 300); } };
const sh = (c) => run("adb shell " + JSON.stringify(c)); const wait = (t) => new Promise((r) => setTimeout(r, t));
const shot = (n) => { execSync(`adb exec-out screencap -p > /tmp/shots/apk-${n}.png`, { shell: "/bin/bash" }); };
const screen = () => { sh("uiautomator dump /sdcard/u.xml"); return sh("cat /sdcard/u.xml"); };
const texts = (x) => [...x.matchAll(/ text="([^"]+)"/g)].map((m) => m[1]).join(" | ").slice(0, 400);
const tap = async (re, n) => { for (let i = 0; i < 15; i++) { const x = screen(); for (const m of x.matchAll(/<node [^>]*>/g)) { const t = (m[0].match(/ text="([^"]*)"/) || [])[1]; const b = m[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/); if (t && b && re.test(t)) { console.log(`RESULT tap ${n}:`, t, "| on screen:", texts(x)); sh(`input tap ${(+b[1] + +b[3]) >> 1} ${(+b[2] + +b[4]) >> 1}`); return true; } } await wait(1500); } console.log(`RESULT NOT FOUND ${n}:`, texts(screen())); return false; };
(async () => {
  console.log("RESULT before", JSON.stringify(sh("pm list packages ai.klorn.app").trim()));
  run("adb push /tmp/apk/a.zip /sdcard/Download/klorn-android-try.zip");
  console.log("RESULT scan", sh("content call --uri content://media --method scan_volume --arg external_primary").trim().slice(0, 200)); await wait(4000);
  sh("am start -a android.intent.action.VIEW_DOWNLOADS"); await wait(8000); shot("1-downloads");
  await tap(/^klorn-android-try(\.zip)?$/, "zip"); await wait(5000); shot("2-zip-open"); console.log("RESULT zip shows", texts(screen()));
  let ok = await tap(/^app-debug(\.apk)?$/, "apk in zip"); await wait(6000); shot("3-apk-in-zip"); console.log("RESULT then", texts(screen()));
  const finish = async (n) => {
    if (/not allowed|Settings/i.test(texts(screen()))) { await tap(/^Settings$/i, "settings"); await wait(3000); shot(n + "a-allow"); await tap(/Allow from this source/i, "allow"); await wait(2000); sh("input keyevent 4"); await wait(4000); }
    shot(n + "b-install"); const did = await tap(/^(Install|Update)$/i, "install"); await wait(15000); shot(n + "c-installed"); console.log("RESULT installer says", texts(screen())); return did;
  };
  const inside = await finish("4"); console.log("RESULT straight from the zip:", inside, sh("pm list packages ai.klorn.app").trim());
  if (!/klorn/.test(sh("pm list packages ai.klorn.app"))) {
    // The way with an unzipped file.
    for (let i = 0; i < 4; i++) sh("input keyevent 4");
    run("adb push /tmp/apk/app-debug.apk /sdcard/Download/app-debug.apk"); sh("content call --uri content://media --method scan_volume --arg external_primary"); await wait(4000);
    sh("am start -a android.intent.action.VIEW_DOWNLOADS"); await wait(6000); shot("5-downloads");
    await tap(/^app-debug(\.apk)?$/, "apk"); await wait(6000); shot("6-after-apk"); console.log("RESULT unzipped:", await finish("7"), sh("pm list packages ai.klorn.app").trim());
  }
  await tap(/^Open$/i, "open"); await wait(15000); shot("8-open"); console.log("RESULT open", texts(screen()));
  console.log("RESULT app crash", sh("logcat -d -b crash | grep -c ai.klorn.app").trim(), sh("dumpsys package ai.klorn.app | grep -E 'versionName|versionCode'").trim());
})();
