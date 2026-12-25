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
  await p.goto("https://localhost/today?scenario=customerReplies"); await wait(4000);
  console.log("RESULT light", JSON.stringify(await dark()));
  sh("cmd uimode night yes"); await wait(3000); console.log("RESULT night, no restart", JSON.stringify(await dark())); await shot("1-night");
  sh("cmd uimode night no"); await wait(3000); console.log("RESULT back to day", JSON.stringify(await dark())); await shot("2-day");
  for (let i = 0; i < 25; i++) {
    const t0 = Date.now(); await p.goto("https://localhost/today?scenario=" + (i % 2 ? "default" : "customerRepliesError"));
    let ok = false; for (let k = 0; k < 60 && !ok; k++) { ok = await p.evaluate(() => document.body.innerText.length > 40); if (!ok) await wait(250); }
    console.log("RESULT boot", i, ok, Date.now() - t0);
    if (!ok) { console.log("BLANK", await p.evaluate(() => JSON.stringify({ html: document.documentElement.outerHTML.slice(0, 1500), res: performance.getEntriesByType("resource").map((r) => [r.name.slice(-40), Math.round(r.duration), r.responseStatus]) }))); console.log("LOGCAT", sh("logcat -d -t 80 | grep -iE 'capacitor|chromium|SecureStorage'").slice(0, 3500)); await shot("blank" + i); }
  }
  process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(1); });
