// Installs the APK the way a person does: from Downloads, through Android's own installer.
const fs = require("fs"); const { execSync } = require("child_process"); fs.mkdirSync("/tmp/shots", { recursive: true });
const run = (c) => { try { return execSync(c, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 5e7 }).toString(); } catch (e) { return "ERR " + String(e.stderr || e).slice(0, 300); } };
const sh = (c) => run("adb shell " + JSON.stringify(c)); const wait = (t) => new Promise((r) => setTimeout(r, t));
const shot = (n) => { execSync(`adb exec-out screencap -p > /tmp/shots/apk-${n}.png`, { shell: "/bin/bash" }); };
const screen = () => { sh("uiautomator dump /sdcard/u.xml"); return sh("cat /sdcard/u.xml"); };
const texts = (x) => [...x.matchAll(/ text="([^"]+)"/g)].map((m) => m[1]).join(" | ").slice(0, 700);
const tap = async (re, n) => { for (let i = 0; i < 15; i++) { const x = screen(); for (const m of x.matchAll(/<node [^>]*>/g)) { const t = (m[0].match(/ text="([^"]*)"/) || [])[1]; const b = m[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/); if (t && b && re.test(t)) { console.log(`RESULT tap ${n}:`, t, "| on screen:", texts(x)); sh(`input tap ${(+b[1] + +b[3]) >> 1} ${(+b[2] + +b[4]) >> 1}`); return true; } } await wait(1500); } console.log(`RESULT NOT FOUND ${n}:`, texts(screen())); return false; };
const http = require("http");
http.createServer((q, r) => { const f = q.url.includes("apk") ? ["app-debug.apk", "application/vnd.android.package-archive"] : ["klorn-android-try.zip", "application/zip"]; console.log("RESULT served", q.url);
  const b = fs.readFileSync(q.url.includes("apk") ? "/tmp/apk/app-debug.apk" : "/tmp/apk/a.zip"); r.writeHead(200, { "content-type": f[1], "content-length": b.length, "content-disposition": `attachment; filename="${f[0]}"` }); r.end(b); }).listen(8000);
const has = () => /klorn/.test(sh("pm list packages ai.klorn.app"));
const runA = (c) => new Promise((r) => require("child_process").exec(c, { maxBuffer: 5e7 }, (e, o) => r(o)));
(async () => {
  console.log("RESULT before", has()); run("adb reverse tcp:8000 tcp:8000");
  sh("echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"); sh("am set-debug-app --persistent com.android.chrome");
  const get = async (what, n) => {
    await runA(`adb shell "am start -a android.intent.action.VIEW -d http://localhost:8000/${what} com.android.chrome"`); await wait(15000); shot(n + "a-browser"); console.log("RESULT browser", texts(screen()));
    if (/Download anyway|Keep/i.test(texts(screen()))) { await tap(/^(Download anyway|Keep)$/i, "keep"); await wait(8000); shot(n + "b-kept"); }
  };
  const allow = async (n) => {
    if (/allowed to install unknown|isn.t allowed/i.test(texts(screen()))) {
      await tap(/^Settings$/i, "settings"); await wait(3000); await tap(/Allow from this source/i, "allow"); await wait(2500); shot(n + "a-allowed");
      for (let i = 0; i < 3 && /Install unknown apps/.test(texts(screen())); i++) { sh("input keyevent KEYCODE_BACK"); await wait(3500); console.log("RESULT back", i + 1, texts(screen()).slice(0, 200)); }
    }
    shot(n + "b-install"); const did = /Install|Update/i.test(texts(screen())) && await tap(/^(Install|Update)$/i, "install"); await wait(20000); shot(n + "c-installed"); console.log("RESULT installer says", texts(screen())); return did;
  };
  await get("try.zip", "1"); sh("am force-stop com.android.chrome");
  sh("am start -a android.intent.action.VIEW_DOWNLOADS"); await wait(8000); shot("2a-downloads"); console.log("RESULT downloads", texts(screen()));
  if (await tap(/^klorn-android-try(\.zip)?$/, "zip")) { await wait(6000); shot("2b-zip"); console.log("RESULT zip shows", texts(screen())); await tap(/^app-debug(\.apk)?$/, "apk in zip"); await wait(8000); shot("2c-apk"); console.log("RESULT then", texts(screen())); await allow("3"); }
  console.log("RESULT ZIP WAY INSTALLED", has());
  if (!has()) {
    for (let i = 0; i < 4; i++) sh("input keyevent KEYCODE_BACK");
    await get("app-debug.apk", "4"); if (!/isn.t allowed|Do you want to install/i.test(texts(screen()))) { if (!(await tap(/^Open$/i, "open file"))) { sh("am start -a android.intent.action.VIEW_DOWNLOADS"); await wait(6000); await tap(/^app-debug(\.apk)?$/, "apk"); } await wait(6000); }
    shot("5-after-apk"); console.log("RESULT then", texts(screen())); await allow("6"); console.log("RESULT PLAIN APK WAY INSTALLED", has());
  }
  if (has()) { if (!(await tap(/^Open$/i, "open app"))) sh("am start -n ai.klorn.app/.MainActivity"); await wait(15000); shot("9-app"); console.log("RESULT app", texts(screen())); }
  process.exit(0);
})();
