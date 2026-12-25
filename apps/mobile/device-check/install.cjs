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
  sh("settings put global package_verifier_user_consent -1");
  console.log("RESULT push", run("adb push /tmp/apk/app-debug.apk /sdcard/Download/app-debug.apk").trim().slice(-120));
  sh("am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/app-debug.apk");
  sh("am start -a android.intent.action.VIEW_DOWNLOADS"); await wait(6000); shot("1-downloads");
  await tap(/^app-debug\.apk$/, "file"); await wait(4000); shot("2-after-file");
  let x = screen();
  if (/Settings/.test(texts(x))) { await tap(/^Settings$/i, "settings"); await wait(3000); shot("3-allow"); await tap(/Allow from this source/i, "allow"); await wait(2000); sh("input keyevent 4"); await wait(3000); }
  shot("4-install"); await tap(/^(Install|Update)$/i, "install"); await wait(15000); shot("5-installed"); console.log("RESULT installer says", texts(screen()));
  console.log("RESULT after", JSON.stringify(sh("pm list packages ai.klorn.app").trim()), sh("dumpsys package ai.klorn.app | grep -E 'versionName|versionCode|targetSdk' | head -2").trim());
})();
