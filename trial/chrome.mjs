// Real Chrome against the real Caddy: chrome.mjs <h2|h3> <windows> <out.json> <stop file> <spki>. Every write carries its own number.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const puppeteer = createRequire("/tmp/pp/")("puppeteer-core");
const [kind, windows, out, stop, spki] = process.argv.slice(2);
const users = JSON.parse(readFileSync("/tmp/tokens.json", "utf8"));
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", `--ignore-certificate-errors-spki-list=${spki}`, "--ignore-certificate-errors", ...(kind === "h3" ? ["--enable-quic", "--origin-to-force-quic-on=localhost:443"] : ["--disable-quic"])], acceptInsecureCerts: true });
const pages = [];
for (let i = 0; i < Number(windows); i++) { // a window of its own each time: its own connections
  const p = await (await b.createBrowserContext()).newPage(); await p.setBypassCSP(true); await p.goto("https://localhost/api/health");
  await p.evaluate((name, token) => {
    performance.setResourceTimingBufferSize(200000); window.log = []; window.going = true; window.open = 0; let n = 0;
    const ask = async (path, key) => { const t = Date.now(); window.open++; try { const r = await fetch(path, { method: key ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(key ? { "content-type": "application/json" } : {}) }, body: key ? JSON.stringify({ type: "FACT", key, content: key }) : undefined, signal: AbortSignal.timeout(30000), cache: "no-store" }); const x = await r.text(); log.push({ t, key, path, v: path === "/api/health" ? x.match(/[0-9a-f]{40}/)?.[0][0] : undefined, s: r.status, ms: Date.now() - t }); } catch (e) { log.push({ t, key, path, s: 0, ms: Date.now() - t, e: `${e.name} ${e.message}` }); } window.open--; };
    const R = ["/api/health", "/api/auth/me", "/api/today/needs-you", "/api/inbox/firewall"]; let r = 0;
    window.a = setInterval(() => window.going && ask(R[r++ % R.length]), 300); window.b = setInterval(() => window.going && ask("/api/memories", `${name}-${++n}`), 450);
  }, `${kind}w${i}`, users[i % users.length].token);
  pages.push(p);
}
writeFileSync(`${out}.ready`, "1");
while (!existsSync(stop)) await new Promise((r) => setTimeout(r, 500));
const all = []; const proto = {};
for (const p of pages) {
  await p.evaluate(() => { window.going = false; }); await p.waitForFunction(() => window.open === 0, { timeout: 60000 });
  all.push(...(await p.evaluate(() => window.log))); for (const x of await p.evaluate(() => performance.getEntriesByType("resource").map((e) => e.nextHopProtocol))) proto[x || "none"] = (proto[x || "none"] ?? 0) + 1;
}
writeFileSync(out, JSON.stringify({ kind: `Chrome ${kind}`, proto, all })); await b.close();
