// Does the app ever stay blank? Cold starts (what a person does) and reloads (what only a script does), and which native call never answered.
const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
// Capacitor keeps every call that waits for an answer in Capacitor.callbacks-like maps; wrap the bridge to name them.
const TRACE = () => { window.__calls = {}; const hook = () => { const b = window.androidBridge; if (!b || b.__hooked) return; const post = b.postMessage.bind(b); try { b.postMessage = (m) => { try { const c = JSON.parse(m); window.__calls[c.callbackId] = c.pluginId + "." + c.methodName; } catch {} return post(m); }; b.__hooked = true; } catch {} };
  hook(); const iv = setInterval(() => { hook(); const C = window.Capacitor; if (C && C.fromNative && !C.__h) { const f = C.fromNative.bind(C); C.fromNative = (r) => { delete window.__calls[r.callbackId]; return f(r); }; C.__h = true; clearInterval(iv); } }, 0); };
const state = () => ({ tabs: (document.body.innerText.trim().length > 20) && !/didn.t open/.test(document.body.innerText), text: document.body.innerText.slice(0, 120), root: document.getElementById("root")?.innerHTML.slice(0, 120), waiting: Object.entries(window.__calls ?? {}).map(([k, v]) => k + " " + v).slice(-12) });
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000); const page = async () => (await d.webView({ pkg: "ai.klorn.app" })).page();
  sh("pm grant ai.klorn.app android.permission.POST_NOTIFICATIONS || true"); await wait(5000); let blank = 0;
  for (let i = 1; i <= 20; i++) { sh("am force-stop ai.klorn.app"); await wait(700); sh("am start -n ai.klorn.app/.MainActivity"); await wait(5000); const p = await page(); let s = await p.evaluate(state); if (!s.tabs) { await wait(8000); s = await p.evaluate(state); } if (!s.tabs) { blank++; console.log("RESULT cold start", i, JSON.stringify(s)); fs.writeFileSync(`${OUT}/blank-cold-${i}.png`, await d.screenshot()); } }
  console.log("RESULT cold starts blank", blank, "of 20"); blank = 0; const p = await page(); await p.addInitScript(TRACE); sh("logcat -c");
  for (let i = 1; i <= 150; i++) { if (i === 76) { sh("svc wifi disable; svc data disable"); await wait(3000); } await p.goto("https://localhost/"); await wait(1200); let s = await p.evaluate(state); if (!s.tabs) { await wait(6000); s = await p.evaluate(state); } if (!s.tabs) { blank++; console.log("RESULT reload", i, i > 75 ? "offline" : "online", JSON.stringify(s)); fs.writeFileSync(`${OUT}/blank-reload-${i}.png`, await d.screenshot()); await wait(6000); console.log("RESULT later", JSON.stringify(await p.evaluate(state))); if (blank > 4) break; } }
  sh("am force-stop ai.klorn.app"); await wait(700); sh("am start -n ai.klorn.app/.MainActivity"); await wait(12000); console.log("RESULT cold start offline", JSON.stringify(await (await page()).evaluate(state))); fs.writeFileSync(`${OUT}/blank-cold-offline.png`, await d.screenshot());
  console.log("RESULT reloads blank", blank); process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(1); });
