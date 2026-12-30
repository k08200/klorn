// Lane rules, connected apps and team in the Android app shell, sample data only.
const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000); let p; const errs = [];
  sh("pm grant ai.klorn.app android.permission.POST_NOTIFICATIONS || true");
  const start = async () => { sh("am force-stop ai.klorn.app"); await wait(1000); sh("am start -n ai.klorn.app/.MainActivity"); await wait(9000); p = await (await d.webView({ pkg: "ai.klorn.app" })).page(); p.setDefaultTimeout(8000); await p.emulateMedia({ colorScheme: null }); p.on("pageerror", (e) => errs.push(String(e).slice(0, 200))); };
  const open = async (path, sc = "default") => { await p.goto(`https://localhost/settings/${path}?scenario=${sc}`); await wait(3500); };
  const finger = async (loc) => { await loc.scrollIntoViewIfNeeded(); const b = await loc.boundingBox(); const r = await p.evaluate(() => devicePixelRatio); const [, ox, oy] = /class="android.webkit.WebView"[^>]*bounds="\[(\d+),(\d+)\]/.exec(sh("uiautomator dump /sdcard/u.xml >/dev/null; cat /sdcard/u.xml")) ?? (console.log("RESULT no WebView bounds"), [0, 0, 0]); sh(`input tap ${Math.round(+ox + (b.x + b.width / 2) * r)} ${Math.round(+oy + (b.y + b.height / 2) * r)}`); await wait(1800); };
  const act = async (n, f) => { try { await f(); } catch (e) { console.log("RESULT FAIL", n, String(e).split("\n")[0].slice(0, 200)); } await wait(900); fs.writeFileSync(`${OUT}/scr-${n}.png`, await d.screenshot());
    console.log("RESULT", n, JSON.stringify(await p.evaluate(() => ({ h1: document.querySelector("h1")?.textContent, dialog: document.querySelector("[role=dialog] h2")?.textContent ?? null, said: [...document.querySelectorAll("[role=alert],[role=status]")].map((e) => e.textContent).filter(Boolean), wide: document.documentElement.scrollWidth > document.documentElement.clientWidth })))); };
  const btn = (n, w = p) => w.getByRole("button", { name: n }).first(); const dlg = () => p.getByRole("dialog"); const back = async () => { sh("input keyevent 4"); await wait(1500); };
  // Back closes the keyboard when it is up, and the sheet when it is not.
  const hideKeyboard = async () => { if (/mInputShown=true/.test(sh("dumpsys input_method"))) await back(); };
  await start(); await p.evaluate(() => window.Capacitor.nativePromise("Preferences", "set", { key: "klorn-locale", value: "ko" })); await wait(4000); await start();
  await act("01-rules", () => open("lane-rules"));
  await act("02-rules-add-keyboard", async () => { await finger(btn("규칙 추가")); await finger(dlg().getByRole("textbox")); await dlg().getByRole("textbox").fill("name@acme.com"); });
  await act("03-rules-choose", async () => { await hideKeyboard(); await finger(dlg().getByRole("radio", { name: /^INFO/ })); });
  await act("04-rules-saved", () => finger(btn("저장", dlg())));
  await act("05-rules-change", () => finger(p.getByRole("button", { name: /billing@cloudpay/ })));
  await act("06-rules-back-key", back);
  await act("07-rules-lost", async () => { await open("lane-rules", "ruleLost"); await finger(p.getByRole("button", { name: /billing@cloudpay/ })); await finger(btn("규칙 삭제", dlg())); });
  await act("08-apps", () => open("connected-apps"));
  await act("09-apps-ask", () => finger(btn(/ChatGPT 연결 해제$/)));
  await act("10-apps-done", () => finger(btn("연결 해제", dlg())));
  await act("11-team", () => open("team"));
  await act("12-team-keyboard", async () => { await finger(p.getByRole("textbox", { name: "이메일 주소" })); await p.getByRole("textbox", { name: "이메일 주소" }).fill("new@acme.com"); });
  await act("13-team-invited", async () => { await hideKeyboard(); await finger(btn("초대 보내기")); });
  await act("14-team-remove-ask", () => finger(btn("김민준 내보내기")));
  await act("15-team-back-key", back);
  await act("16-team-removed", async () => { await finger(btn("김민준 내보내기")); await finger(btn("내보내기", dlg())); });
  sh("cmd uimode night yes"); sh("settings put system font_scale 2.0"); await start();
  await act("17-big-rules", () => open("lane-rules")); await act("18-big-rules-add", () => finger(btn("규칙 추가"))); await act("19-big-apps", () => open("connected-apps")); await act("20-big-team", () => open("team"));
  await act("21-big-team-end", () => p.getByRole("button").last().scrollIntoViewIfNeeded().then(() => p.evaluate(() => [...document.querySelectorAll("main button, .settings button")].at(-1)?.scrollIntoView({ block: "end" }))));
  console.log("RESULT JSERRORS", JSON.stringify([...new Set(errs)])); console.log("CRASHES", sh("logcat -d -b crash | grep -c ai.klorn.app || true").trim()); process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(0); });
