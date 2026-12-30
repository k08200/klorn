// No account and no sign-in: how a DELETE leaves the app. A made-up token on the live server (401 is right), and a server on this runner that prints what arrives.
const { _android } = require("@playwright/test"); const http = require("http"); const { execSync } = require("child_process");
const wait = (t) => new Promise((r) => setTimeout(r, t)); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { const h = { ...q.headers }; if (h.authorization) h.authorization = "(there)"; console.log("RESULT arrived", q.method, q.url, JSON.stringify(h), "body", JSON.stringify(b)); if (q.url === "/204") { s.writeHead(204); s.end(); } else { s.setHeader("content-type", "application/json"); s.end("{}"); } }); }).listen(8099);
(async () => {
  execSync("adb reverse tcp:8099 tcp:8099"); const [d] = await _android.devices(); d.setDefaultTimeout(60000); sh("am force-stop ai.klorn.app"); sh("am start -n ai.klorn.app/.MainActivity"); await wait(12000);
  const p = await (await d.webView({ pkg: "ai.klorn.app" })).page();
  const ask = (n, url, init) => p.evaluate(async ([u, i]) => { const t = Date.now(); try { const r = await fetch(u, i); return { status: r.status, text: (await r.text()).slice(0, 200), ms: Date.now() - t }; } catch (e) { return { error: String(e?.message ?? e), code: e?.code, ms: Date.now() - t }; } }, [url, init]).then((r) => console.log("RESULT", n, JSON.stringify(r)));
  const headers = { Accept: "application/json", "X-Klorn-App": "android/1.0.0", Authorization: "Bearer not-a-token" };
  for (let i = 0; i < 3; i++) await ask("live DELETE account", "https://api.klorn.ai/api/auth/account", { method: "DELETE", headers });
  await ask("live GET me", "https://api.klorn.ai/api/auth/me", { method: "GET", headers });
  await ask("live DELETE json", "https://api.klorn.ai/api/auth/account", { method: "DELETE", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" });
  for (const h of ["localhost", "127.0.0.1"]) for (const u of ["/200", "/204"]) await ask("here DELETE " + h + u, `http://${h}:8099${u}`, { method: "DELETE", headers });
  console.log("LOGCAT", sh("logcat -d | grep -iE 'Capacitor|cleartext' | grep -v 'File:' | tail -40").slice(0, 5000)); process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(1); });
