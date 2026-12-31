// The hard case: HTTP/1.1 with kept connections and no second try. kept.mjs <connections> <out.json> <stop file>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import https from "node:https";
const [n, out, stop] = process.argv.slice(2); const users = JSON.parse(readFileSync("/tmp/tokens.json", "utf8")); const all = []; let going = true;
const ask = (agent, u, path, key) => new Promise((done) => { const t = Date.now(); const body = key ? JSON.stringify({ type: "FACT", key, content: key }) : ""; let q; const end = (x) => { all.push({ t, key, path, ms: Date.now() - t, reused: q.reusedSocket, ...x }); done(); };
  q = https.request({ host: "localhost", port: 443, path, agent, rejectUnauthorized: false, method: key ? "POST" : "GET", timeout: 30000, headers: { authorization: `Bearer ${u.token}`, ...(key ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}) } }, (r) => { let x = ""; r.on("data", (d) => { x += d; }); r.on("end", () => end({ s: r.statusCode, v: path === "/api/health" ? x.match(/[0-9a-f]{40}/)?.[0][0] : undefined })); r.on("error", (e) => end({ s: 0, e: e.code })); });
  q.on("timeout", () => q.destroy(new Error("timeout"))); q.on("error", (e) => end({ s: 0, e: e.code ?? e.message })); q.end(body); });
const R = ["/api/health", "/api/auth/me", "/api/today/needs-you", "/api/inbox/firewall"];
await Promise.all(Array.from({ length: Number(n) }, async (_, i) => { const agent = new https.Agent({ keepAlive: true, maxSockets: 1 }); const u = users[i % users.length];
  for (let k = 1; going; k++) { if (existsSync(stop)) going = false; await ask(agent, u, R[k % 4]); await new Promise((r) => setTimeout(r, 120)); await ask(agent, u, "/api/memories", `h1c${i}-${k}`); await new Promise((r) => setTimeout(r, 120)); } }));
writeFileSync(out, JSON.stringify({ kind: "HTTP/1.1 kept", proto: { "http/1.1": all.length }, all })); process.exit(0);
