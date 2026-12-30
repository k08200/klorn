// The try build used by a new person with a made-up account on the live server: create, look around, close and
// reopen, sign out, sign in, delete it in the app. The log is public: no password, no token is ever printed.
const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process"); const crypto = require("crypto");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
const email = `klorn-try-${crypto.randomBytes(5).toString("hex")}@example.com`, password = crypto.randomBytes(12).toString("base64url");
const api = async (m, p, t, b) => fetch("https://api.klorn.ai/api" + p, { method: m, headers: { ...(b ? { "content-type": "application/json" } : {}), ...(t ? { authorization: "Bearer " + t } : {}) }, body: b && JSON.stringify(b) });
let created = false; const health = async (n) => { try { const r = await fetch("https://api.klorn.ai/api/health"); const j = r.ok ? await r.json() : {}; console.log("RESULT server", n, r.status, "up", Math.round(j.uptime ?? -1), "s", j.commit?.slice(0, 8)); } catch (e) { console.log("RESULT server", n, "ERR", String(e).slice(0, 100)); } };
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000);
  const open = async () => { sh("am start -n ai.klorn.app/.MainActivity"); await wait(9000); const p = await (await d.webView({ pkg: "ai.klorn.app" })).page(); p.setDefaultTimeout(20000); return p; };
  sh("am force-stop ai.klorn.app"); let p = await open(); const errs = []; const listen = (q) => q.on("pageerror", (e) => errs.push(String(e).slice(0, 200))); listen(p);
  const shot = async (n) => fs.writeFileSync(`${OUT}/acc-${n}.png`, await d.screenshot());
  const text = () => p.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 420));
  const say = async (n) => console.log("RESULT", n, JSON.stringify(await text()));
  await p.getByRole("button", { name: "Continue with email" }).click(); await p.getByRole("button", { name: /Create an account/ }).click(); await wait(1200); await shot("01-create"); await say("create form");
  await health("before sign-up"); await p.getByLabel("Email").fill(email); await p.locator("input[type=password]").fill(password); await p.getByRole("button", { name: "Create account", exact: true }).click(); await wait(9000); await health("after sign-up"); await shot("02-created"); await say("after create");
  created = await p.locator("nav").count() > 0; console.log("RESULT account created and signed in", created);
  if (!created) return; await wait(8000); await health("17 s after sign-up"); await wait(8000); await shot("02b-home-later"); await say("home later");
  const tab = async (n) => { await p.locator("nav").first().getByRole("link", { name: n }).first().click(); await wait(6000); await shot("03-" + n.toLowerCase()); await say(n); };
  for (const n of ["Mail", "Calendar", "Files", "Assistant", "Home"]) await tab(n).catch((e) => console.log("RESULT TAB FAILED", n, String(e).slice(0, 200)));
  await p.evaluate(() => { history.pushState({}, "", "/settings"); dispatchEvent(new PopStateEvent("popstate")); }); await wait(4000); await shot("04-settings"); await say("settings");
  sh("am force-stop ai.klorn.app"); p = await open(); listen(p); await shot("05-reopened"); console.log("RESULT still signed in after closing", await p.locator("nav").count() > 0);
  const go = async (path) => { await p.evaluate((x) => { history.pushState({}, "", x); dispatchEvent(new PopStateEvent("popstate")); }, path); await wait(3500); };
  await go("/settings"); await p.getByRole("button", { name: "Sign out" }).first().click(); await wait(2500); await shot("06-sign-out"); const sure = p.getByRole("dialog").getByRole("button", { name: /sign out/i }); if (await sure.count()) await sure.first().click(); await wait(5000); await say("signed out");
  await p.getByRole("button", { name: "Continue with email" }).click(); await p.getByLabel("Email").fill(email); await p.locator("input[type=password]").fill(password); await p.getByRole("button", { name: "Sign in", exact: true }).click(); await wait(8000); await shot("07-signed-in-again"); console.log("RESULT signed in again", await p.locator("nav").count() > 0);
  await go("/settings/delete-account"); await shot("08-delete"); await p.locator("input[type=email]").fill(email); await p.getByRole("button", { name: "Delete my account" }).click(); await wait(9000); await shot("09-deleted"); await say("after delete"); await health("after delete");
  console.log("RESULT page errors", errs.length, JSON.stringify(errs)); console.log("CRASHES", sh("logcat -d -b crash | grep -i klorn | tail -15").slice(0, 1500));
})().catch((e) => console.log("FATAL", String(e).slice(0, 600))).finally(async () => {
  // Never leave the made-up account behind, whatever happened above.
  for (let i = 0; i < 20; i++) { try { const r = await api("POST", "/auth/login", null, { email, password }); console.log("RESULT server sign-in after delete", r.status);
    if (r.status === 401) break; if (r.ok) { const t = (await r.json()).token; const x = await api("DELETE", "/auth/account", t); console.log("RESULT CLEANED UP BY SCRIPT, not by the app", x.status); if (x.ok) break; } } catch (e) { console.log("RESULT cleanup error", String(e).slice(0, 200)); } await wait(90000); }
  process.exit(0);
});
