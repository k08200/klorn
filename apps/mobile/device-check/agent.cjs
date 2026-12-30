// Settings → Assistant permissions in the Android app shell, sample data only.
const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000); let p; const errs = []; const l = process.env.APP_LANG;
  sh("pm grant ai.klorn.app android.permission.POST_NOTIFICATIONS || true");
  const start = async () => { sh("am force-stop ai.klorn.app"); await wait(1000); sh("am start -n ai.klorn.app/.MainActivity"); await wait(9000);
    p = await (await d.webView({ pkg: "ai.klorn.app" })).page(); p.setDefaultTimeout(8000); await p.emulateMedia({ colorScheme: null }); p.on("pageerror", (e) => errs.push(String(e).slice(0, 200))); };
  const open = async (sc, cap) => { for (let i = 0; i < 4; i++) {
    await p.evaluate((c) => (c ? sessionStorage.setItem("cap", c) : sessionStorage.removeItem("cap")), cap ?? null);
    await p.goto(`https://localhost/settings/assistant?scenario=${sc}`); await wait(3500);
    if (await p.evaluate(() => !!document.querySelector(".set-agent"))) return; } };
  const shot = async (n) => { await wait(700); fs.writeFileSync(`${OUT}/ag-${l}-${n}.png`, await d.screenshot());
    console.log("RESULT", l, n, JSON.stringify(await p.evaluate(() => ({ on: document.querySelector("[role=switch]")?.getAttribute("aria-checked") ?? document.querySelector("[role=switch]")?.checked, radio: document.querySelector("input[name=agent-mode]:checked")?.value ?? null,
      server: [window.__klornHubMock.notifications.autonomousAgent, window.__klornHubMock.notifications.agentMode], dialog: document.querySelector("[role=dialog] h2, [role=dialog] [id]")?.textContent ?? null,
      foot: [...document.querySelectorAll(".set-group__foot")].map((e) => e.textContent), alert: [...document.querySelectorAll("[role=alert],[role=status]")].map((e) => e.textContent).filter(Boolean), wide: document.documentElement.scrollWidth > document.documentElement.clientWidth })))); };
  const act = async (n, f) => { try { await f(); } catch (e) { console.log("RESULT FAIL", l, n, String(e).split("\n")[0].slice(0, 200)); } await shot(n); };
  const radio = (v) => p.locator(`.set-agent__mode:has(input[value=${v}])`).click(); const toggle = () => p.locator(".set-row__control--toggle").first().click();
  await wait(6000); await start(); await p.evaluate((v) => window.Capacitor.nativePromise("Preferences", "set", { key: "klorn-locale", value: v }), l);
  await act("01-open", () => open("default"));
  await act("02-off", async () => { await toggle(); await wait(900); });
  await act("03-on-again", async () => { await toggle(); await wait(900); });
  await act("04-shadow", async () => { await radio("SHADOW"); await wait(900); });
  await act("05-suggest", async () => { await radio("SUGGEST"); await wait(900); });
  await act("06-auto-asks", async () => { await radio("AUTO"); await wait(900); });
  await act("07-auto-back-key", async () => { sh("input keyevent 4"); await wait(1500); });
  await act("08-auto-allowed", async () => { await radio("AUTO"); await wait(900); await p.locator(".sheet-cta").click(); await wait(1200); });
  for (const c of ["SHADOW", "SUGGEST", "OFF"]) await act(`09-limit-${c.toLowerCase()}`, () => open("default", c));
  await act("10-lost", async () => { await open("agentLost"); await radio("SHADOW"); await wait(1500); });
  await act("11-offline", async () => { await open("default"); await p.evaluate(() => { history.replaceState(history.state, "", location.pathname); sessionStorage.setItem("klorn-mock-scenario", "offline"); }); await radio("SHADOW"); await wait(1500); });
  sh("cmd uimode night yes"); sh("settings put system font_scale 2.0"); await start();
  await act("12-dark-large", () => open("default", "SUGGEST"));
  await act("13-dark-large-end", () => p.evaluate(() => document.querySelector(".set-agent > :last-child").scrollIntoView({ block: "end" })));
  await act("14-dark-large-auto", async () => { await radio("AUTO"); await wait(900); });
  console.log("RESULT JSERRORS", l, JSON.stringify([...new Set(errs)])); console.log("RESULT CRASHES", l, sh("logcat -d -b crash | grep -c ai.klorn.app || true").trim()); process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(1); });
