// The try build as a person gets it, signed out, against production: which sign-ins it offers, a wrong
// password answered by the server, and that Android hands the return address to this app. No account is used.
const { _android } = require("@playwright/test"); const fs = require("fs"); const { execSync } = require("child_process");
const OUT = "/tmp/shots"; fs.mkdirSync(OUT, { recursive: true }); const sh = (c) => execSync("adb shell " + JSON.stringify(c)).toString();
const wait = (t) => new Promise((r) => setTimeout(r, t));
(async () => {
  const [d] = await _android.devices(); d.setDefaultTimeout(60000); await wait(8000);
  sh("am start -n ai.klorn.app/.MainActivity"); await wait(15000);
  const p = await (await d.webView({ pkg: "ai.klorn.app" })).page();
  const shot = async (n) => fs.writeFileSync(`${OUT}/try-${n}.png`, await d.screenshot());
  await shot("1-welcome"); console.log("RESULT welcome", JSON.stringify(await p.evaluate(() => document.body.innerText.slice(0, 500))));
  console.log("RESULT return address", sh("cmd package resolve-activity --brief -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d 'ai.klorn.app://oauth-callback?code=x'").trim().replace(/\n/g, " "));
  await p.getByRole("button", { name: /Google/ }).click(); await wait(12000); await shot("2-google");
  console.log("RESULT after Google", sh("dumpsys activity activities | grep -m1 -iE 'topResumed'").trim().slice(0, 200));
  sh("input keyevent 4"); await wait(5000); await shot("3-back");
  await p.getByRole("button", { name: /email|이메일/i }).first().click(); await wait(1500);
  await p.locator("input[type=email]").fill("nobody@example.invalid"); await p.locator("input[type=password]").first().fill("not-a-real-one");
  await p.locator("form button[type=submit]").first().click(); await wait(6000); await shot("4-wrong-password");
  console.log("RESULT wrong password", JSON.stringify(await p.evaluate(() => document.querySelector("[role=alert]")?.textContent)));
  console.log("CRASHES", sh("logcat -d -b crash | tail -15").slice(0, 1500)); process.exit(0);
})().catch((e) => { console.log("FATAL", String(e).slice(0, 600)); process.exit(0); });
