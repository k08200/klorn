const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000); await wait(5000);
  sh("am start -n ai.klorn.app/.MainActivity"); await wait(12000);
  const p = await (await d.webView({ pkg: "ai.klorn.app" })).page();
  p.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 300))); p.on("console", (m) => /error|warn/.test(m.type()) && console.log("CONSOLE", m.text().slice(0, 300)));
  const dark = () => p.evaluate(() => ({ dark: matchMedia("(prefers-color-scheme: dark)").matches, bg: getComputedStyle(document.body).backgroundColor }));
  const shot = async (n) => fs.writeFileSync(`${OUT}/dark-${n}.png`, await d.screenshot());
  let q = p;
  const cold = async () => { sh("am force-stop ai.klorn.app"); await wait(1200); sh("am start -n ai.klorn.app/.MainActivity"); await wait(7000); q = await (await d.webView({ pkg: "ai.klorn.app" })).page(); };
  const say = async (n) => console.log("RESULT", n, JSON.stringify(await q.evaluate(() => ({ dark: matchMedia("(prefers-color-scheme: dark)").matches, bg: getComputedStyle(document.body).backgroundColor, text: document.body.innerText.length }))));
  await say("day"); sh("cmd uimode night yes"); await wait(3000); await say("night, open app, theme only"); await wait(5000); await say("night, open app, settings touched"); await shot("1-open");
  sh("cmd uimode night no"); await wait(3000); await say("day again, theme only"); await wait(5000); await say("day again, touched");
  sh("input keyevent 3"); await wait(1500); sh("cmd uimode night yes"); await wait(2000); sh("am start -n ai.klorn.app/.MainActivity"); await wait(8000); await say("night while away"); await shot("2-away");
  await cold(); await say("cold start at night"); await shot("3-cold");
  console.log("DARKLOG", sh("logcat -d -s KLORNDARK").slice(0, 2500)); console.log("WEBVIEW", sh("dumpsys webviewupdate | grep -i 'Current WebView'"));
  for (let i = 0; i < 15; i++) { await cold(); await say("cold " + i); }
  process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(1); });
