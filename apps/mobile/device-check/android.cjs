const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000);
  console.log("DEVICE", d.model(), "Android", sh("getprop ro.build.version.release").trim());
  sh("pm grant ai.klorn.app android.permission.POST_NOTIFICATIONS || true");
  let p; const errs = [];
  const start = async () => {
    sh("am force-stop ai.klorn.app"); await wait(1200); sh("am start -n ai.klorn.app/.MainActivity"); await wait(9000);
    p = await (await d.webView({ pkg: "ai.klorn.app" })).page(); await p.emulateMedia({ colorScheme: null }); p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
  };
  const open = async (sc, l, t = 3500) => { for (let n = 0; n < 4; n++) { await p.goto(`https://localhost/today?scenario=${sc}${l === "en" ? "&content=en" : ""}`); await wait(t); if (await p.evaluate(() => document.body.innerText.length > 40)) break; console.log("RETRY blank after goto", sc, l); } };
  const dark = async (n) => console.log("DARK", process.env.VARIANT, n, JSON.stringify(await p.evaluate(() => ({ dark: matchMedia("(prefers-color-scheme: dark)").matches, bg: getComputedStyle(document.body).backgroundColor }))));
  const show = () => p.evaluate(() => document.querySelector(".creplies")?.scrollIntoView({ block: "center" }));
  const shot = async (name) => {
    await wait(600); fs.writeFileSync(`${OUT}/android-${name}.png`, await d.screenshot());
    console.log("RESULT", name, JSON.stringify(await p.evaluate(() => ({ rows: document.querySelectorAll(".creply").length, block: !!document.querySelector(".creplies"), alert: document.querySelector(".creplies [role=alert]")?.textContent, note: document.querySelector(".creplies__notice")?.innerText, over: document.scrollingElement.scrollWidth - innerWidth, clipped: [...document.querySelectorAll(".creplies *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").length, lang: document.documentElement.lang }))));
  };
  const act = async (name, f) => { try { await f(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0].slice(0, 200)); } await shot(name); };
  await wait(8000);
  if (process.env.VARIANT === "large") {
    for (const f of ["1.0", "1.3", "2.0"]) {
      sh("settings put system font_scale " + f); await start(); await p.evaluate(() => window.Capacitor.nativePromise("Preferences", "set", { key: "klorn-locale", value: "ko" }));
      await open("customerReplies", "ko"); await shot("scale" + f + "-today");
      await p.goto("https://localhost/calendar"); await wait(4000);
      await p.evaluate(() => [...document.querySelectorAll("button,[role=tab],[role=radio]")].find((b) => /^(주|주간|Week)$/.test(b.textContent.trim()))?.click()); await wait(2000); await shot("scale" + f + "-week");
      await p.evaluate(() => document.querySelector(".cal-head__month-btn")?.click()); await wait(1500); await shot("scale" + f + "-month");
    }
    sh("settings put system font_scale 1.0"); process.exit(0);
  }
  await start(); await open("customerReplies", "ko"); await dark("day");
  sh("cmd uimode night yes"); await wait(4000); await dark("night, app open"); await shot("dark-switch-open");
  sh("cmd uimode night no"); await wait(4000); await dark("day again, app open");
  sh("input keyevent 3"); await wait(1500); sh("cmd uimode night yes"); await wait(2000); sh("am start -n ai.klorn.app/.MainActivity"); await wait(5000); await dark("night while away"); await shot("dark-switch-away");
  await start(); await dark("cold start at night"); sh("cmd uimode night no"); await wait(3000);
  if (process.env.VARIANT === "themed") process.exit(0);
  for (const l of ["ko", "en"]) {
    await start(); await p.evaluate((v) => window.Capacitor.nativePromise("Preferences", "set", { key: "klorn-locale", value: v }), l);
    await act(`${l}-1-list`, () => open("customerReplies", l));
    await act(`${l}-2-done`, async () => { await p.locator(".creply__done button").first().click(); await wait(1200); });
    await act(`${l}-3-undone`, async () => { await p.locator(".creplies__notice button").first().click(); await wait(1200); });
    await act(`${l}-4-empty`, () => open("default", l));
    await act(`${l}-5-server-error`, () => open("customerRepliesError", l, 10000));
    await act(`${l}-6-save-error`, async () => { await open("customerRepliesSaveError", l); await p.locator(".creply__done button").first().click(); await wait(1200); });
    await act(`${l}-7-offline-start`, () => open("offline", l, 10000));
    await act(`${l}-8-offline-later`, async () => { await open("customerReplies", l); await p.evaluate(() => { history.replaceState(history.state, "", "/today"); sessionStorage.setItem("klorn-mock-scenario", "offline"); }); await p.locator(".creply__done button").first().click(); await wait(1200); });
    sh("cmd uimode night yes"); await start();
    await act(`${l}-9-dark`, async () => { await open("customerReplies", l); await show(); });
    await dark(l); sh("cmd uimode night no"); sh("settings put system font_scale 2.0"); await start();
    await act(`${l}-10-large-text`, async () => { await open("customerReplies", l); await p.evaluate(() => document.querySelector(".creplies").scrollIntoView({ block: "start" })); });
    sh("settings put system font_scale 1.0"); await wait(1500);
  }
  console.log("JSERRORS", JSON.stringify([...new Set(errs)])); console.log("CRASHES", sh("logcat -d -b crash | tail -15").slice(0, 1500)); process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(1); });
