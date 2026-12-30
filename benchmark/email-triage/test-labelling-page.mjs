// Browser test of labelling/label.html: two people label all 200 mails, export,
// and agreement.mjs reads both files unchanged. Needs the repo's Playwright:
//
//   pnpm install && node --test benchmark/email-triage/test-labelling-page.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { parseCsv } from "./agreement.mjs";
import { QUESTIONS, readJsonl } from "./lib.mjs";

const { chromium } = createRequire(resolve("packages/web/package.json"))("@playwright/test");
const here = "benchmark/email-triage";
const PAGE = pathToFileURL(resolve(`${here}/labelling/label.html`)).href;
const { ids } = JSON.parse(readFileSync(`${here}/labelling/sample-ids.json`, "utf8"));
const mails = new Map(readJsonl(`${here}/data/boundary.mails.jsonl`).map((m) => [m.id, m]));
const dir = mkdtempSync(join(tmpdir(), "label-"));
let browser;
before(async () => {
  const executablePath = process.env.CHROMIUM_PATH;
  browser = await chromium.launch(executablePath ? { executablePath } : {});
});
after(() => browser.close());

/** A fresh browser profile with the page open; every request it makes is recorded. */
async function open(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, ...options });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  page.on("request", (r) => requests.push(r.url()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("dialog", (d) => d.accept());
  await page.goto(PAGE);
  return { context, page, requests, errors };
}
const save = async (page) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
  const path = join(dir, `${Date.now()}-${download.suggestedFilename()}`);
  await download.saveAs(path);
  return { path, name: download.suggestedFilename() };
};
const answer = (n, q) => QUESTIONS[q][n % QUESTIONS[q].length];
const KEY = { within_24h: "1", later: "2", never: "3", personal: "4", scheduling: "5", record: "6", reading: "7", promotion: "8", phishing: "9", yes: "y", no: "n" };

test("two people label everything and agreement.mjs reads their files", async () => {
  const { context, page, requests, errors } = await open();
  const note = '헷갈림, "사람" 또는\n기록';

  await page.click("#who-A");
  for (let i = 0; i < ids.length; i++) {
    const mail = mails.get(ids[i]);
    assert.equal(await page.textContent("#subject"), mail.subject);
    assert.equal(await page.textContent("#body"), mail.body);
    for (const q of Object.keys(QUESTIONS)) await page.keyboard.press(KEY[answer(i, q)]);
    if (i === 3) {
      await page.keyboard.press("u");
      await page.fill("#note", note);
      await page.locator("#subject").focus();
    }
    await page.keyboard.press("ArrowRight");
  }
  const a = await save(page);
  assert.equal(a.name, "sheet-A.csv");

  // The other person starts empty, on the same computer, and answers by mouse.
  await page.click("#home");
  await page.click("#who-B");
  assert.equal(await page.locator('#questions [aria-pressed="true"]').count(), 0);
  for (let i = 0; i < ids.length; i++) {
    for (const q of Object.keys(QUESTIONS)) {
      const value = q === "act" && i < 20 ? answer(i + 1, q) : answer(i, q);
      await page.click(`button[data-q="${q}"][data-value="${value}"]`);
    }
    if (i < ids.length - 1) await page.click("#next");
  }
  const b = await save(page);
  assert.equal(b.name, "sheet-B.csv");

  const rows = parseCsv(readFileSync(a.path, "utf8"));
  assert.deepEqual(rows.map((r) => r.id), ids);
  rows.forEach((r, i) => { for (const q of Object.keys(QUESTIONS)) assert.equal(r[q], answer(i, q)); });
  assert.equal(rows[3].unsure, "x");
  assert.equal(rows[3].note, note);

  const report = execFileSync("node", [`${here}/agreement.mjs`, `--a=${a.path}`, `--b=${b.path}`], { encoding: "utf8" });
  assert.match(report, /200 mails answered by both \(of 200 and 200\)/);
  assert.match(report, /\| act \| 90\.0% /);
  assert.match(report, /\| kind \| 100\.0% \| 1\.000 /);
  assert.match(report, /Disagreements to adjudicate: 20\./);
  assert.deepEqual(requests.filter((u) => !u.startsWith("blob:")), [PAGE]);
  assert.deepEqual(errors, []);
  await context.close();
});

test("closing and reopening resumes; a saved file restores on another device", async () => {
  const { context, page } = await open();
  await page.click("#who-A");
  for (const key of ["2", "4", "y", "ArrowRight", "3"]) await page.keyboard.press(key);
  await page.close();
  const again = await context.newPage();
  again.on("dialog", (d) => d.accept());
  await again.goto(PAGE);
  assert.equal(await again.textContent("#who-A"), "A (1/200)");
  assert.equal(await again.textContent("#who-B"), "B (0/200)");
  await again.click("#who-A");
  assert.equal(await again.textContent("#subject"), mails.get(ids[1]).subject);
  assert.equal(await again.getAttribute('[data-value="never"]', "aria-pressed"), "true");
  const { path } = await save(again);

  const other = await open();
  await other.page.click("#who-B");
  await other.page.click("#more-title");
  const file = { name: "sheet-A.csv", mimeType: "text/csv", buffer: readFileSync(path) };
  await other.page.setInputFiles("#restore", file);
  await other.page.waitForFunction(() => document.getElementById("restore-result").textContent !== "");
  assert.equal(await other.page.getAttribute("#progress", "value"), "0", "B cannot load A's file");
  await other.page.click("#home");
  await other.page.click("#who-A");
  await other.page.setInputFiles("#restore", file);
  await other.page.waitForFunction(() => document.getElementById("progress").value === 1);
  await context.close();
  await other.context.close();
});

test("mail text stays text, even if it is written as HTML", async () => {
  const { context, page, errors } = await open();
  await page.click("#who-A");
  const index = ids.findIndex((id) => /<[^>]+>/.test(mails.get(id).body) || /https?:/.test(mails.get(id).body));
  for (let i = 0; i < index; i++) await page.click("#next");
  assert.equal(await page.locator("#body *").count(), 0);
  assert.equal(await page.locator("a").count(), 0);

  // A hostile mail in the data: no element, no script, no end of the data block.
  const hostile = '</script><script>window.hit=1</script><img src=x onerror="window.hit=1"><a href="https://example.com">x</a>';
  const source = readFileSync(`${here}/labelling/label.html`, "utf8");
  const [, json] = /id="data">([\s\S]*?)<\/script>/.exec(source);
  const data = JSON.parse(json);
  data[0].body = data[0].subject = hostile;
  const path = join(dir, "hostile.html");
  writeFileSync(path, source.replace(json, () => JSON.stringify(data).replace(/</g, "\\u003c")));
  await page.goto(pathToFileURL(path).href);
  await page.click("#who-B");
  assert.equal(await page.textContent("#body"), hostile);
  assert.equal(await page.locator("article img, article script, a").count(), 0);
  assert.equal(await page.evaluate(() => window.hit), undefined);
  assert.deepEqual(errors, []);
  await context.close();
});

test("phone: the questions are one press away from any place in a long mail", async () => {
  const { context, page } = await open({ viewport: { width: 360, height: 740 } });
  await page.click("#who-A");
  const longest = ids.reduce((best, id, i) => (mails.get(id).body.length > mails.get(ids[best]).body.length ? i : best), 0);
  for (let i = 0; i < longest; i++) await page.click("#next");
  const top = (selector) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().top, selector);
  assert.ok((await top("#answers")) > 740, "the questions start below the screen");
  assert.equal(await page.textContent("#jump"), "질문으로");
  await page.click("#jump");
  assert.ok(Math.abs(await top("#answers")) < 5);
  assert.equal(await page.textContent("#jump"), "메일로");
  await page.click("#jump");
  assert.equal(await page.evaluate(() => scrollY), 0);
  await context.close();
});

for (const [name, viewport, colorScheme] of [
  ["phone", { width: 360, height: 740 }, "light"],
  ["phone, dark", { width: 390, height: 844 }, "dark"],
  ["desktop", { width: 1280, height: 800 }, "light"],
]) {
  test(`${name}: 44px targets, no sideways scroll, AA contrast, both languages`, async () => {
    const { context, page } = await open({ viewport, colorScheme });
    await page.click("#who-A");
    await page.click('[data-value="later"]');
    await page.click("#rules-title");
    await page.click("#more-title");
    for (const language of ["ko", "en"]) {
      if (language === "en") await page.click("#lang");
      assert.equal(await page.getAttribute("html", "lang"), language);
      const found = await page.evaluate(() => {
        const seen = (e) => e.getClientRects().length > 0;
        const small = [...document.querySelectorAll("button, summary, textarea, input[type=file], label.check")]
          .filter(seen)
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44; })
          .map((e) => e.id || e.dataset.value);
        const rgb = (c) => c.match(/[\d.]+/g).map(Number);
        const lum = (c) => rgb(c).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        const back = (e) => { for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if ((rgb(c)[3] ?? 1) === 1) return c; } return "rgb(255,255,255)"; };
        const faint = [...document.querySelectorAll("body *")]
          .filter((e) => seen(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()))
          .filter((e) => { const [x, y] = [lum(getComputedStyle(e).color), lum(back(e))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) < 4.5; })
          .map((e) => e.textContent.slice(0, 40));
        return { small, faint, wide: document.documentElement.scrollWidth - innerWidth };
      });
      assert.deepEqual(found, { small: [], faint: [], wide: 0 });
    }
    await context.close();
  });
}
